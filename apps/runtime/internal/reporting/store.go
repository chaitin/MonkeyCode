/**
 * [INPUT]: 依赖本机文件系统与上报协议类型。
 * [OUTPUT]: 提供原子落盘与轮次封存；保存策略待确认边界，恢复已决定的丢弃；固定工具身份、标题和日志区间，旧 forbidden 恢复时重新校验登记。
 * [POS]: 上报持久化边界；先封存日志范围，再允许后台生成。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package reporting

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

type diskState struct {
	BuiltThrough  int64          `json:"built_through"`
	Candidate     bool           `json:"candidate,omitempty"`
	PolicyPending *policyPending `json:"policy_pending,omitempty"`
	Excluded      bool           `json:"excluded,omitempty"`
	OldestPending string         `json:"oldest_pending,omitempty"`
	Version       int            `json:"version"`
	Session       Session        `json:"session"`
	AckedState    int64          `json:"acked_state"`
	AckedTurn     int64          `json:"acked_turn"`
	NextTurn      int64          `json:"next_turn"`
	Pending       *pending       `json:"pending,omitempty"`
	Terminal      *terminal      `json:"terminal,omitempty"`
	Cwd           string         `json:"cwd"` // 仅本机使用，用于合并文件改动。
	Transient     bool           `json:"transient,omitempty"`
	Held          string         `json:"held,omitempty"`
	TurnHeld      string         `json:"turn_held,omitempty"`
	BuildError    string         `json:"build_error,omitempty"`
	Purged        bool           `json:"purged,omitempty"`
	Bytes         int64          `json:"bytes"`
	LastSuccess   string         `json:"last_success,omitempty"`
}

func (st *diskState) holdReason() string {
	for _, reason := range []string{st.Held, st.TurnHeld, st.BuildError} {
		if reason != "" {
			return reason
		}
	}
	return ""
}

// migrateHold 迁移可确定来源的报告错误；旧 forbidden 丢失原始原因，须重新校验登记。
func (st *diskState) migrateHold() {
	switch st.Held {
	case "forbidden":
		// 旧版把任意 403 都永久挂起，PUT/POST 来源已丢失；保留快照原样重试，确认后再上传轮次。
		st.AckedState = 0
	case "local_build_failed", "local_recovery_failed", "reporting_invalid_sealed_turn", "reporting_report_index_mismatch", "reporting_invalid_event_range", "reporting_invalid_event_log", "reporting_invalid_engine_message":
		st.BuildError, st.Held = st.Held, ""
	case "report_conflict", "cursor_mismatch", "unknown_resources_snapshot", "reporting_missing_report", "reporting_invalid_report", "reporting_missing_snapshot", "reporting_payload_too_large":
		st.TurnHeld, st.Held = st.Held, ""
	}
}

func cloneState(st *diskState) *diskState {
	data, _ := json.Marshal(st)
	var copied diskState
	_ = json.Unmarshal(data, &copied)
	return &copied
}
func readJSON(path string, out any) error {
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	return json.Unmarshal(data, out)
}

// 复用 store 的持久化写入：文件先同步，再发布文件名。
func durableJSON(path string, v any) error {
	data, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return durableWrite(path, data)
}
func durableWrite(path string, data []byte) error { return store.WriteDurable(path, data) }
func (s *Service) folder(id string) string        { return filepath.Join(s.root, id) }
func (s *Service) reportPath(id string, index int64) string {
	return filepath.Join(s.folder(id), "turns", fmt.Sprintf("%010d.json", index))
}
func (s *Service) sealedPath(id string, index int64) string {
	return filepath.Join(s.folder(id), "sealed", fmt.Sprintf("%010d.json", index))
}
func (s *Service) snapshotPath(id, snapshot string) string {
	return filepath.Join(s.folder(id), "snapshots", snapshot[7:]+".json")
}
func (s *Service) save(id string, st *diskState) error {
	if err := durableJSON(filepath.Join(s.folder(id), "state.json"), st); err != nil {
		return err
	}
	s.states[id] = st
	return nil
}
func (s *Service) eventPath(id string, st *diskState) string {
	if st.Transient {
		return filepath.Join(s.folder(id), "events.jsonl")
	}
	return filepath.Join(s.opts.ProfileDir, "runtime", "sessions", id, "events.jsonl")
}
func (s *Service) load() error {
	entries, err := os.ReadDir(s.root)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	for _, entry := range entries {
		id := entry.Name()
		if !entry.IsDir() || !validID(id) {
			continue
		}
		var st diskState
		if err := readJSON(filepath.Join(s.folder(id), "state.json"), &st); err != nil {
			s.corrupt++
			s.log("reporting state unreadable: " + id)
			continue
		}
		if (st.Version != 1 && st.Version != 2) || st.NextTurn < 1 || st.AckedTurn < 0 || st.AckedTurn >= st.NextTurn || (st.Pending != nil && (!validSnapshotID(st.Pending.Turn.SnapshotID) || st.Pending.Turn.Index != st.NextTurn-1 || st.Pending.Offset < 0)) {
			s.corrupt++
			continue
		}
		if st.Version == 1 {
			st.Version = 2
			st.BuiltThrough = readyTurn(&st)
		}
		if st.BuiltThrough < st.AckedTurn || st.BuiltThrough > readyTurn(&st) {
			s.corrupt++
			continue
		}
		if p := st.PolicyPending; p != nil && (p.From < 1 || p.From > st.NextTurn || st.BuiltThrough >= p.From) {
			s.corrupt++
			continue
		}
		st.migrateHold()
		s.states[id] = &st
		if st.Session.Client.MachineID != s.opts.Device.MachineID {
			st.Held = "not_host"
			continue
		}
		if st.Excluded {
			continue
		}
		if st.PolicyPending != nil && st.PolicyPending.Discard {
			if err := s.resolvePendingPolicyLocked(id, false); err != nil {
				s.states[id].BuildError = "local_policy_failed"
				s.log("reporting policy cleanup failed: " + id)
				continue
			}
			st = *s.states[id]
		}
		if st.Pending != nil {
			if err := s.sealLocked(id, nil, true); err != nil {
				// sealLocked 可能已提交终态并替换内存状态，要标记当前对象。
				s.states[id].BuildError = "local_recovery_failed"
				s.log("reporting recovery failed: " + id)
			}
		}
		s.cleanupConfirmed(id, st.AckedTurn)
		entries, _ := os.ReadDir(filepath.Join(s.folder(id), "sealed"))
		for _, entry := range entries {
			index, err := strconv.ParseInt(strings.TrimSuffix(entry.Name(), ".json"), 10, 64)
			if err == nil && index <= st.BuiltThrough {
				_ = os.Remove(filepath.Join(s.folder(id), "sealed", entry.Name()))
			}
		}
	}
	var excluded []string
	for id, st := range s.states {
		if st.Excluded {
			excluded = append(excluded, id)
		}
		if st.Purged {
			s.purgeChildren(id)
		}
	}
	s.discardExcluded(excluded)
	return nil
}

// sealLocked 只保存不可变的事件区间和上下文；整轮聚合由后台执行。
func (s *Service) sealLocked(id string, end *terminal, recovered bool) error {
	original := s.states[id]
	if original == nil || original.Pending == nil {
		return nil
	}
	if original.PolicyPending != nil && original.PolicyPending.Discard {
		return s.resolvePendingPolicyLocked(id, false)
	}
	st := cloneState(original)
	if st.Transient {
		file, err := os.OpenFile(s.eventPath(id, st), os.O_RDWR|os.O_CREATE, 0600)
		if err != nil {
			return err
		}
		err = file.Sync()
		closeErr := file.Close()
		if err != nil {
			return err
		}
		if closeErr != nil {
			return closeErr
		}
	}
	if st.Terminal == nil || st.Terminal.EndOffset == nil {
		if err := s.mergeDiscoveryLocked(id, st.Pending); err != nil {
			return err
		}
		if end == nil {
			end = &terminal{Reason: "interrupted"}
		}
		stat, err := os.Stat(s.eventPath(id, st))
		if err != nil {
			return err
		}
		boundary := stat.Size()
		copied := *end
		copied.EndOffset = &boundary
		st.Terminal = &copied
		if err = s.save(id, st); err != nil {
			return err
		}
		s.clearDiscoveryLocked(id)
		st = cloneState(st)
	}
	path := s.sealedPath(id, st.Pending.Turn.Index)
	var existing sealedTurn
	if err := readJSON(path, &existing); errors.Is(err, os.ErrNotExist) {
		sealed := sealedTurn{Pending: st.Pending, Terminal: st.Terminal, Recovered: recovered, Cwd: st.Cwd, Transient: st.Transient}
		// 封存时固定会话当前标题；之后到达的摘要或改名只更新会话快照，不改写已封存的轮次。
		if st.Session.Title != nil {
			title := *st.Session.Title
			sealed.Pending.Turn.Title = &title
			sealed.Pending.Turn.TitleSource = st.Session.TitleSource
		}
		if err = durableJSON(path, sealed); err != nil {
			return err
		}
	} else if err != nil {
		return err
	} else if existing.Pending == nil || existing.Pending.Turn.Index != st.Pending.Turn.Index {
		return errors.New("reporting_sealed_index_mismatch")
	}
	if st.OldestPending == "" {
		st.OldestPending = st.Pending.Turn.StartedAt
	}
	st.Pending = nil
	st.Terminal = nil
	return s.save(id, st)
}

// cleanupConfirmed 补做确认后崩溃未完成的回收；分批读取，内存不随积压增长。
func (s *Service) cleanupConfirmed(id string, acked int64) {
	directory, err := os.Open(filepath.Join(s.folder(id), "turns"))
	if err != nil {
		return
	}
	defer directory.Close()
	for {
		entries, err := directory.ReadDir(64)
		for _, entry := range entries {
			if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".json") {
				continue
			}
			index, parseErr := strconv.ParseInt(strings.TrimSuffix(entry.Name(), ".json"), 10, 64)
			if parseErr == nil && index > 0 && index <= acked {
				_ = os.Remove(filepath.Join(s.folder(id), "turns", entry.Name()))
			}
		}
		if err != nil {
			if !errors.Is(err, io.EOF) {
				s.log("reporting cleanup incomplete: " + id)
			}
			return
		}
	}
}
