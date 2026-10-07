package sync

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	gosync "sync"
	"syscall"
	"time"

	"github.com/google/uuid"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

// 技能包缓存（与 sync/skill-packages.ts 对应）：按内容摘要下载、校验、解包到版本目录。
// 只有明确的需求才产生工作：目录刷新从不排队下载。

// PackageSource 是要准备的一个包。
type PackageSource struct {
	ID               string
	Name             string
	PackageSHA256    string
	DownloadPath     string
	PackageSizeBytes *int64
	Category         string
	StorageID        string
	// ExpertID 只在包经由这个专家授权时有值
	ExpertID string
	// ResourceID：专家私有资源不能取得全局技能身份
	ResourceID string
}

// PreparedPackage 是准备好的包。
type PreparedPackage struct {
	Path        string
	Version     string
	CommandName string
	Invokable   bool
}

// PackageState 是一个包此刻的状态（SkillPackageState）。
type PackageState struct {
	ResourceID      string `json:"resourceId"`
	PackageVersion  string `json:"packageVersion"`
	StateVersion    int64  `json:"stateVersion"`
	Status          string `json:"status"`
	DownloadedBytes *int64 `json:"downloadedBytes,omitempty"`
	TotalBytes      *int64 `json:"totalBytes,omitempty"`
	ErrorCode       string `json:"errorCode,omitempty"`
}

// PackagesChanged 是状态增量通知。
type PackagesChanged struct {
	StateVersion int64          `json:"stateVersion"`
	Items        []PackageState `json:"items"`
}

type cacheEntry struct {
	Version            string `json:"version"`
	CommandName        string `json:"commandName"`
	Invokable          bool   `json:"invokable"`
	RelativePath       string `json:"relativePath"`
	LegacyRelativePath string `json:"legacyRelativePath,omitempty"`
	Invalid            bool   `json:"invalid,omitempty"`
}

type packageEntry struct {
	source    PackageSource
	state     PackageState
	ctx       context.Context
	cancel    context.CancelCauseFunc
	done      chan struct{}
	result    PreparedPackage
	err       error
	consumers int
	started   bool
	priority  int
}

var (
	storageIDPattern  = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,128}$`)
	sha256Pattern     = regexp.MustCompile(`^[a-f0-9]{64}$`)
	legacyExpertKey   = regexp.MustCompile(`^(team|mine|shared)/(expert-[a-f0-9]{64})/([a-f0-9]{64})$`)
	unsafePackageName = regexp.MustCompile(`[\\\x00:]`)
)

const (
	maxPackageBytes  = 20 * 1024 * 1024
	maxContentBytes  = 50 * 1024 * 1024
	maxPackageFiles  = 500
	maxManifestBytes = 512 * 1024
	downloadTimeout  = 60 * time.Second
)

// SkillPackages 下载并发布技能包。
type SkillPackages struct {
	profileDir      string
	api             *controlplane.API
	valid           func(source PackageSource) bool
	indexFile       string
	expertIndexFile string
	mu              gosync.Mutex
	cache           map[string]*cacheEntry
	expertCache     map[string]*cacheEntry
	indexDirty      bool
	expertDirty     bool
	entries         map[string]*packageEntry
	queue           []*packageEntry
	running         int
	unpacking       int
	unpackWaiters   []chan struct{}
	sequence        int64
	stopped         bool
	changed         map[string]PackageState
	changedOrder    []string
	flushTimer      *time.Timer
	indexTimer      *time.Timer
	listeners       map[int64]func(notification PackagesChanged)
	listenerSeq     int64
}

// Subscribe 登记状态增量的监听（100ms 合并一次）；返回取消函数。
func (p *SkillPackages) Subscribe(listener func(notification PackagesChanged)) func() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.listenerSeq++
	id := p.listenerSeq
	if p.listeners == nil {
		p.listeners = map[int64]func(PackagesChanged){}
	}
	p.listeners[id] = listener
	return func() {
		p.mu.Lock()
		delete(p.listeners, id)
		p.mu.Unlock()
	}
}

func readCache(path string) map[string]*cacheEntry {
	out := map[string]*cacheEntry{}
	data, err := os.ReadFile(path)
	if err != nil {
		return out
	}
	_ = json.Unmarshal(data, &out)
	for key, entry := range out {
		if entry == nil {
			delete(out, key)
		}
	}
	return out
}

// NewSkillPackages 建缓存；valid 判断一个来源此刻是否仍被目录授权。
func NewSkillPackages(profileDir string, api *controlplane.API, valid func(source PackageSource) bool) *SkillPackages {
	root := store.ResourceRoot(profileDir)
	p := &SkillPackages{profileDir: profileDir, api: api, valid: valid, indexFile: filepath.Join(root, "skills", ".packages.json"), expertIndexFile: filepath.Join(root, "experts", ".skill-packages.json"), entries: map[string]*packageEntry{}, changed: map[string]PackageState{}}
	p.cache = readCache(p.indexFile)
	p.expertCache = readCache(p.expertIndexFile)
	return p
}

func (p *SkillPackages) key(source PackageSource) string {
	return source.Category + "/" + source.StorageID + "/" + source.PackageSHA256
}

func (p *SkillPackages) legacyPath(source PackageSource) string {
	return filepath.Join(ResourceFolder(p.profileDir, "skills", source.Category, source.StorageID, "server"), source.PackageSHA256)
}

func (p *SkillPackages) path(source PackageSource) string {
	if source.ExpertID != "" {
		return filepath.Join(ExpertSkillFolder(p.profileDir, source.Category, source.ExpertID, source.ID), source.PackageSHA256)
	}
	return p.legacyPath(source)
}

func (p *SkillPackages) cacheFor(source PackageSource) map[string]*cacheEntry {
	if source.ExpertID != "" {
		return p.expertCache
	}
	return p.cache
}

func (p *SkillPackages) relative(path string) string {
	rel, err := filepath.Rel(store.ResourceRoot(p.profileDir), path)
	if err != nil {
		return path
	}
	return rel
}

func (p *SkillPackages) cachedLocked(source PackageSource) *PreparedPackage {
	cached := p.cacheFor(source)[p.key(source)]
	if cached == nil || cached.Version != source.PackageSHA256 {
		return nil
	}
	path := p.path(source)
	if cached.RelativePath != p.relative(path) {
		return nil
	}
	return &PreparedPackage{Path: path, Version: cached.Version, CommandName: cached.CommandName, Invokable: cached.Invokable}
}

// Cached 是索引里记着的已发布版本（不探测文件）。
func (p *SkillPackages) Cached(source PackageSource) *PreparedPackage {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.cachedLocked(source)
}

func (p *SkillPackages) readyLocked(source PackageSource) bool {
	entry := p.entries[p.key(source)]
	cached := p.cacheFor(source)[p.key(source)]
	if p.stopped || !p.valid(source) {
		return false
	}
	if entry != nil && (entry.state.Status != "ready" || entry.ctx.Err() != nil) {
		return false
	}
	if cached != nil && cached.Invalid {
		return false
	}
	return p.cachedLocked(source) != nil
}

// Ready 复用已发布的版本索引：正常发送与恢复从不探测包文件。
func (p *SkillPackages) Ready(source PackageSource) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.readyLocked(source)
}

// Forget：显式重试或读取失败只让这个包的索引项失效。
func (p *SkillPackages) Forget(source PackageSource) {
	p.mu.Lock()
	key := p.key(source)
	if entry := p.entries[key]; entry != nil {
		entry.cancel(errors.New("skill_cache_invalidated"))
	}
	delete(p.entries, key)
	if cached := p.cacheFor(source)[key]; cached != nil {
		cached.Invalid = true
	}
	if source.ExpertID != "" {
		p.expertDirty = true
	} else {
		p.indexDirty = true
	}
	p.flushIndexLocked(false)
	p.mu.Unlock()
}

// ForgetPaths 在回收器删文件之前先把索引里的记录去掉。
func (p *SkillPackages) ForgetPaths(paths []string) error {
	if len(paths) == 0 {
		return nil
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	retired := map[string]bool{}
	for _, path := range paths {
		retired[p.relative(path)] = true
	}
	for key, entry := range p.entries {
		if retired[p.relative(p.path(entry.source))] {
			err := errors.New("skill_cache_collected")
			entry.cancel(err)
			p.finishLocked(entry, PreparedPackage{}, err)
			delete(p.entries, key)
			if current, ok := p.changed[entry.source.ResourceID]; ok && current.StateVersion == entry.state.StateVersion {
				delete(p.changed, entry.source.ResourceID)
			}
		}
	}
	for _, item := range []struct {
		cache  map[string]*cacheEntry
		expert bool
	}{{p.cache, false}, {p.expertCache, true}} {
		for key, entry := range item.cache {
			switch {
			case retired[entry.RelativePath]:
				delete(item.cache, key)
			case entry.LegacyRelativePath != "" && retired[entry.LegacyRelativePath]:
				entry.LegacyRelativePath = ""
			default:
				continue
			}
			if item.expert {
				p.expertDirty = true
			} else {
				p.indexDirty = true
			}
		}
	}
	return p.flushIndexLocked(true)
}

// RetiredPaths 是旧位置：登记给带租约的回收器，迁移本身从不删除。
func (p *SkillPackages) RetiredPaths() []string {
	p.mu.Lock()
	defer p.mu.Unlock()
	out := []string{}
	for key, entry := range p.expertCache {
		match := legacyExpertKey.FindStringSubmatch(key)
		if match == nil || entry.LegacyRelativePath == "" {
			continue
		}
		path := filepath.Join(ResourceFolder(p.profileDir, "skills", match[1], match[2], "server"), match[3])
		if entry.LegacyRelativePath == p.relative(path) {
			if _, err := os.Stat(path); err == nil {
				out = append(out, path)
			}
		}
	}
	return out
}

// CommandNameOf：已从目录消失的技能只剩包索引里的命令名可用于展示。
func (p *SkillPackages) CommandNameOf(storageID string) string {
	p.mu.Lock()
	defer p.mu.Unlock()
	keys := make([]string, 0, len(p.cache))
	for key := range p.cache {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	for _, key := range keys {
		parts := strings.Split(key, "/")
		if len(parts) > 1 && parts[1] == storageID && !p.cache[key].Invalid {
			return p.cache[key].CommandName
		}
	}
	return ""
}

// State 是一个包的状态。
func (p *SkillPackages) State(source PackageSource) PackageState {
	p.mu.Lock()
	defer p.mu.Unlock()
	if entry := p.entries[p.key(source)]; entry != nil {
		return entry.state
	}
	status := "absent"
	if p.readyLocked(source) {
		status = "ready"
	}
	return PackageState{ResourceID: source.ResourceID, PackageVersion: source.PackageSHA256, StateVersion: p.sequence, Status: status}
}

// States 是全部仍被授权的包的状态。
func (p *SkillPackages) States() []PackageState {
	p.mu.Lock()
	defer p.mu.Unlock()
	keys := make([]string, 0, len(p.entries))
	for key := range p.entries {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	out := []PackageState{}
	for _, key := range keys {
		entry := p.entries[key]
		if p.valid(entry.source) {
			out = append(out, entry.state)
		}
	}
	return out
}

func (p *SkillPackages) updateLocked(entry *packageEntry, status string, extra func(state *PackageState)) {
	if p.entries[p.key(entry.source)] != entry {
		return
	}
	p.sequence++
	entry.state = PackageState{ResourceID: entry.source.ResourceID, PackageVersion: entry.source.PackageSHA256, StateVersion: p.sequence, Status: status}
	if extra != nil {
		extra(&entry.state)
	}
	if _, seen := p.changed[entry.state.ResourceID]; !seen {
		p.changedOrder = append(p.changedOrder, entry.state.ResourceID)
	}
	p.changed[entry.state.ResourceID] = entry.state
	if p.flushTimer == nil && !p.stopped {
		p.flushTimer = time.AfterFunc(100*time.Millisecond, p.flush)
	}
}

func (p *SkillPackages) flush() {
	p.mu.Lock()
	if p.flushTimer != nil {
		p.flushTimer.Stop()
		p.flushTimer = nil
	}
	if len(p.changed) == 0 || p.stopped {
		p.mu.Unlock()
		return
	}
	notification := PackagesChanged{StateVersion: p.sequence, Items: []PackageState{}}
	for _, id := range p.changedOrder {
		if state, ok := p.changed[id]; ok {
			notification.Items = append(notification.Items, state)
		}
	}
	p.changed = map[string]PackageState{}
	p.changedOrder = nil
	var handlers []func(PackagesChanged)
	for _, listener := range p.listeners {
		handlers = append(handlers, listener)
	}
	p.mu.Unlock()
	for _, handler := range handlers {
		handler(notification)
	}
}

// Invalidate：目录刷新后不再授权的来源一律中止。
func (p *SkillPackages) Invalidate() {
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, entry := range p.entries {
		if !p.valid(entry.source) {
			entry.cancel(errors.New("skill_unavailable"))
		}
	}
}

// Ensure 准备一个包：已就绪立即返回，否则排队下载；ctx 取消只放弃本次等待。
func (p *SkillPackages) Ensure(ctx context.Context, source PackageSource, priority int) (PreparedPackage, error) {
	p.mu.Lock()
	if p.stopped || !p.valid(source) {
		p.mu.Unlock()
		return PreparedPackage{}, errors.New("skill_unavailable")
	}
	if err := ctx.Err(); err != nil {
		p.mu.Unlock()
		return PreparedPackage{}, context.Cause(ctx)
	}
	if !storageIDPattern.MatchString(source.StorageID) || !sha256Pattern.MatchString(source.PackageSHA256) {
		p.mu.Unlock()
		return PreparedPackage{}, errors.New("Invalid skill package identity")
	}
	if p.readyLocked(source) {
		cached := p.cachedLocked(source)
		p.mu.Unlock()
		return *cached, nil
	}
	key := p.key(source)
	entry := p.entries[key]
	if entry == nil || entry.state.Status == "failed" || entry.ctx.Err() != nil || (entry.state.Status == "ready" && !p.readyLocked(source)) {
		entryCtx, cancel := context.WithCancelCause(context.Background())
		p.sequence++
		entry = &packageEntry{source: source, ctx: entryCtx, cancel: cancel, done: make(chan struct{}), priority: priority, state: PackageState{ResourceID: source.ResourceID, PackageVersion: source.PackageSHA256, StateVersion: p.sequence, Status: "queued"}}
		p.entries[key] = entry
		p.queue = append(p.queue, entry)
		p.updateLocked(entry, "queued", nil)
	}
	if priority > entry.priority {
		entry.priority = priority
	}
	sort.SliceStable(p.queue, func(i, j int) bool { return p.queue[i].priority > p.queue[j].priority })
	entry.consumers++
	p.pumpLocked()
	p.mu.Unlock()
	var cause error
	select {
	case <-entry.done:
	case <-ctx.Done():
		cause = context.Cause(ctx)
	}
	p.mu.Lock()
	entry.consumers--
	if entry.consumers == 0 && entry.state.Status != "ready" && entry.state.Status != "failed" {
		entry.cancel(errors.New("skill_preparation_cancelled"))
	}
	p.mu.Unlock()
	if cause != nil {
		select {
		case <-entry.done:
		default:
			return PreparedPackage{}, cause
		}
	}
	return entry.result, entry.err
}

func (p *SkillPackages) pumpLocked() {
	for !p.stopped && p.running < 4 && len(p.queue) > 0 {
		entry := p.queue[0]
		p.queue = p.queue[1:]
		if entry.ctx.Err() != nil || !p.valid(entry.source) {
			p.updateLocked(entry, "absent", nil)
			p.finishLocked(entry, PreparedPackage{}, errors.New("skill_unavailable"))
			continue
		}
		entry.started = true
		p.running++
		go p.run(entry)
	}
}

func (p *SkillPackages) finishLocked(entry *packageEntry, value PreparedPackage, err error) {
	select {
	case <-entry.done:
		return
	default:
	}
	entry.result, entry.err = value, err
	close(entry.done)
}

func (p *SkillPackages) run(entry *packageEntry) {
	value, err := p.prepare(entry)
	p.mu.Lock()
	if err == nil && !p.valid(entry.source) {
		err = errors.New("skill_unavailable")
	}
	if err == nil && entry.ctx.Err() != nil {
		err = context.Cause(entry.ctx)
	}
	if err == nil {
		p.updateLocked(entry, "ready", nil)
	} else if entry.ctx.Err() != nil {
		p.updateLocked(entry, "absent", nil)
	} else {
		code := err.Error()
		p.updateLocked(entry, "failed", func(state *PackageState) { state.ErrorCode = code })
	}
	p.finishLocked(entry, value, err)
	p.running--
	p.mu.Unlock()
	p.flush()
	p.mu.Lock()
	p.pumpLocked()
	p.mu.Unlock()
}

func (p *SkillPackages) readMetadata(directory string, version string) (PreparedPackage, error) {
	file := filepath.Join(directory, "SKILL.md")
	info, err := os.Lstat(file)
	if err != nil {
		return PreparedPackage{}, err
	}
	if !info.Mode().IsRegular() {
		return PreparedPackage{}, errors.New("Invalid cached skill manifest")
	}
	if info.Size() > maxManifestBytes {
		return PreparedPackage{}, errors.New("skill_content_too_large")
	}
	data, err := os.ReadFile(file)
	if err != nil {
		return PreparedPackage{}, err
	}
	if !utf8Valid(data) {
		return PreparedPackage{}, errors.New("Invalid SKILL.md encoding")
	}
	name, _, invokable, err := store.SkillFrontmatter(string(data))
	if err != nil {
		return PreparedPackage{}, err
	}
	return PreparedPackage{Path: directory, Version: version, CommandName: name, Invokable: invokable}, nil
}

func (p *SkillPackages) prepare(entry *packageEntry) (PreparedPackage, error) {
	source := entry.source
	ctx := entry.ctx
	target := p.path(source)
	if prepared, err := p.readMetadata(target, source.PackageSHA256); err == nil {
		if ctx.Err() != nil {
			return PreparedPackage{}, context.Cause(ctx)
		}
		p.remember(source, prepared)
		return prepared, nil
	} else if ctx.Err() != nil {
		return PreparedPackage{}, context.Cause(ctx)
	}
	temporary := fmt.Sprintf("%s.tmp-%s", target, uuid.NewString())
	archive := temporary + ".zip"
	ownsUnpackSlot := false
	if err := os.MkdirAll(filepath.Dir(target), 0o700); err != nil {
		return PreparedPackage{}, err
	}
	defer func() {
		if ownsUnpackSlot {
			p.mu.Lock()
			if len(p.unpackWaiters) > 0 {
				next := p.unpackWaiters[0]
				p.unpackWaiters = p.unpackWaiters[1:]
				close(next)
			} else {
				p.unpacking--
			}
			p.mu.Unlock()
		}
		_ = os.RemoveAll(temporary)
		_ = os.Remove(archive)
	}()
	publish := func() (PreparedPackage, error) {
		if ctx.Err() != nil {
			return PreparedPackage{}, context.Cause(ctx)
		}
		if !p.valid(source) {
			return PreparedPackage{}, errors.New("skill_unavailable")
		}
		// 已发布的版本从不替换：活动会话可能还在读
		if err := os.Rename(temporary, target); err != nil && !errors.Is(err, fs.ErrExist) && !errors.Is(err, syscall.ENOTEMPTY) {
			return PreparedPackage{}, err
		}
		prepared, err := p.readMetadata(target, source.PackageSHA256)
		if err != nil {
			return PreparedPackage{}, err
		}
		if ctx.Err() != nil {
			return PreparedPackage{}, context.Cause(ctx)
		}
		if !p.valid(source) {
			return PreparedPackage{}, errors.New("skill_unavailable")
		}
		p.remember(source, prepared)
		return prepared, nil
	}
	if source.ExpertID != "" {
		p.mu.Lock()
		legacy := p.cache[p.key(source)]
		p.mu.Unlock()
		if legacy != nil && legacy.Version == source.PackageSHA256 && legacy.RelativePath == p.relative(p.legacyPath(source)) {
			prepared, err := p.copyLegacy(ctx, source, temporary, legacy, publish)
			if err == nil {
				return prepared, nil
			}
			_ = os.RemoveAll(temporary)
			if ctx.Err() != nil || !p.valid(source) {
				return PreparedPackage{}, err
			}
			// 不完整或不安全的旧缓存经带认证的下载路径修复
		}
	}
	zero := int64(0)
	p.mu.Lock()
	p.updateLocked(entry, "downloading", func(state *PackageState) { state.DownloadedBytes = &zero; state.TotalBytes = source.PackageSizeBytes })
	p.mu.Unlock()
	downloadCtx, cancel := context.WithTimeout(ctx, downloadTimeout)
	defer cancel()
	response, err := p.api.Fetch(downloadCtx, source.DownloadPath, controlplane.RequestOptions{})
	if err != nil {
		return PreparedPackage{}, err
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 || response.Body == nil {
		return PreparedPackage{}, errors.New("skill_download_failed")
	}
	file, err := os.OpenFile(archive, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return PreparedPackage{}, err
	}
	hash := sha256.New()
	var bytes int64
	buffer := make([]byte, 1024*1024)
	for {
		if ctx.Err() != nil {
			file.Close()
			return PreparedPackage{}, context.Cause(ctx)
		}
		count, readErr := response.Body.Read(buffer)
		if count > 0 {
			bytes += int64(count)
			if bytes > maxPackageBytes {
				file.Close()
				return PreparedPackage{}, errors.New("Skill ZIP exceeds 20 MiB")
			}
			hash.Write(buffer[:count])
			if _, err := file.Write(buffer[:count]); err != nil {
				file.Close()
				return PreparedPackage{}, err
			}
			downloaded := bytes
			p.mu.Lock()
			p.updateLocked(entry, "downloading", func(state *PackageState) {
				state.DownloadedBytes = &downloaded
				state.TotalBytes = source.PackageSizeBytes
			})
			p.mu.Unlock()
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			file.Close()
			if ctx.Err() != nil {
				return PreparedPackage{}, context.Cause(ctx)
			}
			return PreparedPackage{}, errors.New("skill_download_failed")
		}
	}
	if err := file.Close(); err != nil {
		return PreparedPackage{}, err
	}
	if ctx.Err() != nil {
		return PreparedPackage{}, context.Cause(ctx)
	}
	if hex.EncodeToString(hash.Sum(nil)) != source.PackageSHA256 {
		return PreparedPackage{}, errors.New("skill_checksum_mismatch")
	}
	p.mu.Lock()
	p.updateLocked(entry, "verifying", nil)
	if p.unpacking >= 2 {
		wait := make(chan struct{})
		p.unpackWaiters = append(p.unpackWaiters, wait)
		p.mu.Unlock()
		select {
		case <-wait:
		case <-ctx.Done():
			// 轮到我们时把名额还回去
			go func() {
				<-wait
				p.mu.Lock()
				if len(p.unpackWaiters) > 0 {
					next := p.unpackWaiters[0]
					p.unpackWaiters = p.unpackWaiters[1:]
					close(next)
				} else {
					p.unpacking--
				}
				p.mu.Unlock()
			}()
			return PreparedPackage{}, context.Cause(ctx)
		}
	} else {
		p.unpacking++
		p.mu.Unlock()
	}
	ownsUnpackSlot = true
	if ctx.Err() != nil {
		return PreparedPackage{}, context.Cause(ctx)
	}
	data, err := os.ReadFile(archive)
	if err != nil {
		return PreparedPackage{}, err
	}
	entries, err := store.ReadZip(data, maxPackageFiles, maxContentBytes)
	if err != nil {
		return PreparedPackage{}, err
	}
	var manifests []store.ZipEntry
	for _, item := range entries {
		if item.Name == "SKILL.md" || strings.HasSuffix(item.Name, "/SKILL.md") {
			manifests = append(manifests, item)
		}
	}
	if len(manifests) != 1 {
		return PreparedPackage{}, errors.New("Invalid skill manifest")
	}
	manifest := manifests[0]
	root := strings.TrimSuffix(manifest.Name, "SKILL.md")
	if len(manifest.Data) > maxManifestBytes {
		return PreparedPackage{}, errors.New("skill_content_too_large")
	}
	if !utf8Valid(manifest.Data) {
		return PreparedPackage{}, errors.New("Invalid SKILL.md encoding")
	}
	if _, _, _, err := store.SkillFrontmatter(string(manifest.Data)); err != nil {
		return PreparedPackage{}, err
	}
	names := map[string]bool{}
	for _, item := range entries {
		if ctx.Err() != nil {
			return PreparedPackage{}, context.Cause(ctx)
		}
		if !strings.HasPrefix(item.Name, root) {
			return PreparedPackage{}, errors.New("Invalid skill package root")
		}
		name := item.Name[len(root):]
		if name == "" || cleanPosix(name) != name || strings.HasPrefix(name, "/") || containsDotDot(name) || unsafePackageName.MatchString(name) || names[name] {
			return PreparedPackage{}, errors.New("Invalid skill package path")
		}
		names[name] = true
		path := filepath.Join(temporary, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			return PreparedPackage{}, err
		}
		if err := os.WriteFile(path, item.Data, 0o600); err != nil {
			return PreparedPackage{}, err
		}
	}
	return publish()
}

// copyLegacy 把专家技能包从旧位置复制过来；超限或内容不符时报错让调用方走下载。
func (p *SkillPackages) copyLegacy(ctx context.Context, source PackageSource, temporary string, legacy *cacheEntry, publish func() (PreparedPackage, error)) (PreparedPackage, error) {
	from := p.legacyPath(source)
	var files int
	var bytes int64
	err := filepath.Walk(from, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		if ctx.Err() != nil {
			return context.Cause(ctx)
		}
		if !info.IsDir() && !info.Mode().IsRegular() {
			return errors.New("Invalid legacy skill cache")
		}
		rel, _ := filepath.Rel(from, path)
		dest := filepath.Join(temporary, rel)
		if info.IsDir() {
			return os.MkdirAll(dest, 0o700)
		}
		files++
		bytes += info.Size()
		if files > maxPackageFiles || bytes > maxContentBytes {
			return errors.New("Legacy skill cache exceeds limits")
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		return os.WriteFile(dest, data, 0o600)
	})
	if err != nil {
		return PreparedPackage{}, err
	}
	metadata, err := p.readMetadata(temporary, source.PackageSHA256)
	if err != nil {
		return PreparedPackage{}, err
	}
	if metadata.CommandName != legacy.CommandName || metadata.Invokable != legacy.Invokable {
		return PreparedPackage{}, errors.New("Legacy skill metadata changed")
	}
	return publish()
}

func (p *SkillPackages) remember(source PackageSource, prepared PreparedPackage) {
	p.mu.Lock()
	defer p.mu.Unlock()
	key := p.key(source)
	value := &cacheEntry{Version: prepared.Version, CommandName: prepared.CommandName, Invokable: prepared.Invokable, RelativePath: p.relative(prepared.Path)}
	if source.ExpertID != "" {
		legacyPath := p.relative(p.legacyPath(source))
		legacy := p.cache[key]
		if legacy != nil && legacy.RelativePath == legacyPath {
			value.LegacyRelativePath = legacyPath
		} else if existing := p.expertCache[key]; existing != nil {
			value.LegacyRelativePath = existing.LegacyRelativePath
		}
		p.expertCache[key] = value
		p.expertDirty = true
		if legacy != nil && legacy.RelativePath == legacyPath {
			delete(p.cache, key)
			p.indexDirty = true
		}
	} else {
		p.cache[key] = value
		p.indexDirty = true
	}
	if p.indexTimer == nil {
		p.indexTimer = time.AfterFunc(200*time.Millisecond, func() {
			p.mu.Lock()
			defer p.mu.Unlock()
			_ = p.flushIndexLocked(false)
		})
	}
}

func (p *SkillPackages) flushIndexLocked(required bool) error {
	if p.indexTimer != nil {
		p.indexTimer.Stop()
		p.indexTimer = nil
	}
	if _, err := os.Stat(store.ResourceRoot(p.profileDir)); err != nil {
		return nil
	}
	// 先记下新位置，再去掉旧索引项
	if p.expertDirty {
		if err := store.WriteJSON(p.expertIndexFile, p.expertCache); err != nil {
			if required {
				return err
			}
			return nil
		}
		p.expertDirty = false
	}
	if p.indexDirty {
		if err := store.WriteJSON(p.indexFile, p.cache); err != nil {
			if required {
				return err
			}
			return nil
		}
		p.indexDirty = false
	}
	return nil
}

// Stop 中止全部下载并落盘索引。
func (p *SkillPackages) Stop() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.stopped = true
	if p.flushTimer != nil {
		p.flushTimer.Stop()
		p.flushTimer = nil
	}
	if p.indexTimer != nil || p.indexDirty || p.expertDirty {
		_ = p.flushIndexLocked(false)
	}
	stopped := errors.New("Runtime stopped")
	for _, entry := range p.entries {
		entry.cancel(stopped)
	}
	for _, entry := range p.queue {
		p.finishLocked(entry, PreparedPackage{}, stopped)
	}
	p.queue = nil
}

func cleanPosix(name string) string {
	cleaned := filepath.ToSlash(filepath.Clean(filepath.FromSlash(name)))
	if strings.HasSuffix(name, "/") && !strings.HasSuffix(cleaned, "/") {
		cleaned += "/"
	}
	return cleaned
}

func containsDotDot(name string) bool {
	for _, part := range strings.Split(name, "/") {
		if part == ".." {
			return true
		}
	}
	return false
}

func utf8Valid(data []byte) bool {
	return json.Valid(append(append([]byte(`"`), jsonEscapeBytes(data)...), '"'))
}

// jsonEscapeBytes 只为编码校验服务：把控制字符与引号转义后交给 json.Valid 判断 UTF-8 合法性。
func jsonEscapeBytes(data []byte) []byte {
	out := make([]byte, 0, len(data))
	for _, b := range data {
		switch {
		case b == '"' || b == '\\':
			out = append(out, '\\', b)
		case b < 0x20:
			out = append(out, []byte(fmt.Sprintf("\\u%04x", b))...)
		default:
			out = append(out, b)
		}
	}
	return out
}
