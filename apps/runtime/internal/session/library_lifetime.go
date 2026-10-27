// [INPUT]: 依赖资源目录、会话资源配置、store 的原子 JSON 写入。
// [OUTPUT]: 提供资源租约、会话持久引用及无引用版本回收；只保存变化的引用，空状态通知不扫描回收。
// [POS]: Library 的资源生命周期边界；坏引用账本暂停回收，不能按空引用重建。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

// Retain 给一份配置登记租约：准备期间与活动会话引用的版本目录不被回收。
func (l *Library) Retain(sessionID string, config *engine.ResourceConfig, expert *CompiledExpert) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	paths := map[string]bool{}
	for _, ref := range append(append([]engine.ResourceRef{}, config.Skills...), config.Experts...) {
		if ref.Enabled && l.owned(ref.Path) {
			paths[ref.Path] = true
		}
	}
	l.leases[sessionID+"/"+fmt.Sprint(config.Revision)] = &lease{paths: paths, config: config}
	sources := l.leases[sessionID+"/sources"]
	if sources == nil {
		sources = &lease{paths: map[string]bool{}}
		l.leases[sessionID+"/sources"] = sources
	}
	for path := range paths {
		sources.paths[path] = true
	}
	if !strings.HasPrefix(sessionID, "create-") {
		previous := l.sessionSources[sessionID]
		wasDirty := l.sessionSourcesDirty
		changed := false
		for path := range sources.paths {
			if !previous[path] {
				changed = true
				break
			}
		}
		if changed {
			next := map[string]bool{}
			for path := range previous {
				next[path] = true
			}
			for path := range sources.paths {
				next[path] = true
			}
			l.sessionSources[sessionID] = next
			l.sessionSourcesDirty = true
		}
		if err := l.saveSessionSourcesLocked(); err != nil {
			if previous == nil {
				delete(l.sessionSources, sessionID)
			} else {
				l.sessionSources[sessionID] = previous
			}
			l.sessionSourcesDirty = wasDirty
			return err
		}
	}
	if expert != nil {
		l.leases[sessionID+"/expert"] = &lease{paths: map[string]bool{expert.Path: true}}
	}
	return nil
}

// Settled：引擎确认了某个 revision 之后，释放更早的准备期租约。
func (l *Library) Settled(sessionID string, snapshot *engine.ResourceSnapshot) {
	l.mu.Lock()
	defer l.mu.Unlock()
	released := false
	for key, entry := range l.leases {
		if !strings.HasPrefix(key, sessionID+"/") || entry.config == nil || entry.config.Revision > snapshot.Revision {
			continue
		}
		pending := false
		for _, item := range snapshot.Items {
			if (item.Kind == "skill" || item.Kind == "expert") && item.Status == "preparing" {
				pending = true
			}
		}
		if !pending {
			delete(l.leases, key)
			released = true
		}
	}
	if released {
		l.collectLocked()
	}
}

// Release 放掉一个会话（或准备期 id）的全部租约。
func (l *Library) Release(sessionID string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	for key := range l.leases {
		if strings.HasPrefix(key, sessionID+"/") {
			delete(l.leases, key)
		}
	}
	l.collectLocked()
}

// Discard 放掉某个 revision 的租约。
func (l *Library) Discard(sessionID string, revision int64) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.leases, sessionID+"/"+fmt.Sprint(revision))
	l.collectLocked()
}

// ForgetSession：会话删除。
func (l *Library) ForgetSession(sessionID string) {
	l.mu.Lock()
	if _, ok := l.sessionSources[sessionID]; ok {
		delete(l.sessionSources, sessionID)
		l.sessionSourcesDirty = true
	}
	l.mu.Unlock()
	l.Release(sessionID)
}

func (l *Library) saveSessionSourcesLocked() error {
	// 历史引用无法重建时保留坏账本，使重启后仍暂停回收；不把新会话的局部引用冒充完整账本。
	if l.sessionSourcesInvalid || !l.sessionSourcesDirty {
		return nil
	}
	out := map[string][]string{}
	for id, paths := range l.sessionSources {
		var list []string
		for path := range paths {
			rel, _ := filepath.Rel(l.root, path)
			list = append(list, filepath.ToSlash(rel))
		}
		sort.Strings(list)
		out[id] = list
	}
	if err := store.WriteJSON(filepath.Join(l.root, ".session-resource-versions.json"), out); err != nil {
		return fmt.Errorf("save session resource references: %w", err)
	}
	l.sessionSourcesDirty = false
	return nil
}

func (l *Library) loadSessionSources() {
	path := filepath.Join(l.root, ".session-resource-versions.json")
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		// 有历史会话时不能把丢失账本视为首次启动；历史引用仍可能指向旧版本。
		sessions, readErr := os.ReadDir(filepath.Join(l.profileDir, "runtime", "sessions"))
		if (readErr == nil && len(sessions) == 0) || errors.Is(readErr, os.ErrNotExist) {
			l.sessionSourcesDirty = true
			return
		}
		// 旧版只有引用过资源才写会话账本；历史对话只用规则时，空版本账本可证明没有包引用。
		var versions []string
		if exists, loadErr := store.ReadJSON(l.ledger, &versions); loadErr == nil && exists && versions != nil && len(versions) == 0 {
			l.sessionSourcesDirty = true
			return
		}
	}
	var sources map[string][]string
	valid := err == nil && json.Unmarshal(data, &sources) == nil && sources != nil
	if valid {
		for id, paths := range sources {
			set := map[string]bool{}
			if paths == nil {
				valid = false
			}
			for _, relative := range paths {
				full := filepath.Join(l.root, filepath.FromSlash(relative))
				if !l.owned(full) {
					valid = false
					break
				}
				set[full] = true
			}
			l.sessionSources[id] = set
		}
	}
	if !valid {
		l.sessionSourcesInvalid = true
		l.log("session resource references unavailable: " + path + "; preserving the ledger and disabling package collection")
	}
}

var localPackage = regexp.MustCompile(`^(?:skills|experts)/(?:team|user|shared)/local/[^/]+/[a-f0-9]{64}$`)

func (l *Library) collectLocked() {
	if err := l.saveSessionSourcesLocked(); err != nil {
		l.log(err.Error())
		return
	}
	keep := map[string]bool{}
	for path := range l.current {
		keep[path] = true
	}
	for _, entry := range l.leases {
		for path := range entry.paths {
			keep[path] = true
		}
	}
	for _, paths := range l.sessionSources {
		for path := range paths {
			keep[path] = true
		}
	}
	// 两个目录都拉到了才回收；清单缺失的专家由 PackagePaths 继续保护它上一轮的包
	if !l.sessionSourcesInvalid && (l.source == nil || l.source.CanPrunePackages()) {
		var retired []string
		for path := range l.known {
			if keep[path] {
				continue
			}
			rel, _ := filepath.Rel(l.root, path)
			if l.source == nil && !localPackage.MatchString(filepath.ToSlash(rel)) {
				continue
			}
			retired = append(retired, path)
		}
		sort.Strings(retired)
		if l.source != nil {
			var owned []string
			for _, path := range retired {
				if l.owned(path) {
					owned = append(owned, path)
				}
			}
			l.source.ForgetPackages(owned)
		}
		for _, path := range retired {
			if l.owned(path) {
				_ = os.RemoveAll(path)
			}
			delete(l.known, path)
		}
	}
	var entries []string
	for path := range l.known {
		rel, _ := filepath.Rel(l.root, path)
		entries = append(entries, filepath.ToSlash(rel))
	}
	sort.Strings(entries)
	if entries == nil {
		entries = []string{}
	}
	serialized, _ := json.Marshal(entries)
	if string(serialized) == l.lastLedger {
		return
	}
	if err := store.WriteJSON(l.ledger, entries); err != nil {
		l.log("resource ledger: " + err.Error())
	} else {
		l.lastLedger = string(serialized)
	}
}
