// [INPUT]: 依赖账号目录、会话工作区查询和上传记录。
// [OUTPUT]: 提供可恢复上传槽位的创建、查询、取消和过期回收。
// [POS]: 每个 runtime 一份上传服务；全局锁只用于索引与配额，字节流按槽位串行。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package upload

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/device"
)

type Options struct {
	ProfileDir string
	Workspace  func(sessionID string) string
	Log        func(string)
}

type slot struct {
	mu       sync.Mutex
	record   record
	reserved int64
	purpose  string
}

type Service struct {
	mu        sync.Mutex
	root      string
	workspace func(string) string
	slots     map[string]*slot
	streams   chan struct{}
	now       func() time.Time
	writeFile func(string, []byte) error
	log       func(string)
	stop      context.CancelFunc
	done      chan struct{}
}

func New(opts Options) (*Service, error) {
	s := &Service{root: filepath.Join(opts.ProfileDir, "runtime", "uploads"), workspace: opts.Workspace, slots: map[string]*slot{}, streams: make(chan struct{}, 8), now: time.Now, writeFile: durableWrite, log: opts.Log, done: make(chan struct{})}
	if s.workspace == nil {
		return nil, ErrInvalid
	}
	if err := os.MkdirAll(s.root, 0700); err != nil {
		return nil, err
	}
	entries, err := os.ReadDir(s.root)
	if err != nil {
		return nil, err
	}
	for _, entry := range entries {
		if !validID(entry.Name()) || !entry.IsDir() {
			return nil, ErrInvalid
		}
		r, err := readRecord(filepath.Join(s.root, entry.Name(), "slot.json"))
		if errors.Is(err, os.ErrNotExist) {
			// 创建未受理就退出时，只可能留下应用创建的空槽位。
			if err := os.RemoveAll(filepath.Join(s.root, entry.Name())); err != nil {
				return nil, err
			}
			continue
		}
		if err != nil || r.UploadID != entry.Name() {
			return nil, ErrInvalid
		}
		s.slots[r.UploadID] = &slot{record: r, reserved: 2 * r.Size, purpose: r.Purpose}
	}
	s.cleanupAndLog()
	ctx, stop := context.WithCancel(context.Background())
	s.stop = stop
	go func() {
		defer close(s.done)
		tick := time.NewTicker(time.Minute)
		defer tick.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-tick.C:
				s.cleanupAndLog()
			}
		}
	}()
	return s, nil
}

func (s *Service) Close() { s.stop(); <-s.done }

func (s *Service) Create(target device.Identity, req Request) (Snapshot, error) {
	target, err := target.Normalized()
	if err != nil || !validRequest(req) {
		return Snapshot{}, ErrInvalid
	}
	s.cleanupAndLog()
	workspace := s.workspace(req.SessionID)
	if workspace == "" {
		return Snapshot{}, ErrNotFound
	}
	workspace, err = filepath.EvalSymlinks(workspace)
	if err != nil {
		return Snapshot{}, ErrUnavailable
	}
	workspace, err = filepath.Abs(workspace)
	if err != nil {
		return Snapshot{}, ErrUnavailable
	}
	s.mu.Lock()
	if existing := s.slots[req.UploadID]; existing != nil {
		s.mu.Unlock()
		existing.mu.Lock()
		defer existing.mu.Unlock()
		if existing.record.Target != target || existing.record.Request != req {
			return Snapshot{}, ErrConflict
		}
		if err := s.check(existing, target, req.SessionID); err != nil {
			return Snapshot{}, err
		}
		return snapshot(existing.record), nil
	}
	defer s.mu.Unlock()
	// 每份槽位预留两份文件空间，覆盖跨文件系统完成时的复制峰值。
	var reserved int64
	for _, item := range s.slots {
		if (item.purpose == "") == (req.Purpose == "") {
			reserved += item.reserved
		}
	}
	limit := MaxReservedBytes
	if req.Purpose != "" {
		limit = MaxDesignReservedBytes
	}
	if len(s.slots) >= MaxSlots || reserved+2*req.Size > limit {
		return Snapshot{}, ErrQuota
	}
	r := record{Version: 1, Snapshot: Snapshot{Request: req, Target: target, State: "uploading", ExpiresAt: s.now().Add(SlotTTL).UTC()}, Workspace: workspace}
	if err := s.save(r); err != nil {
		return Snapshot{}, err
	}
	s.slots[req.UploadID] = &slot{record: r, reserved: 2 * r.Size, purpose: r.Purpose}
	return snapshot(r), nil
}

func (s *Service) lookup(id string) (*slot, error) {
	if !validID(id) {
		return nil, ErrInvalid
	}
	s.mu.Lock()
	item := s.slots[id]
	s.mu.Unlock()
	if item == nil {
		return nil, ErrNotFound
	}
	return item, nil
}

func (s *Service) check(item *slot, target device.Identity, sessionID string) error {
	r := item.record
	if target != r.Target || sessionID != r.SessionID {
		return ErrNotFound
	}
	if r.State == "cancelled" || !s.now().Before(r.ExpiresAt) {
		return ErrExpired
	}
	workspace := s.workspace(sessionID)
	if workspace == "" {
		return ErrNotFound
	}
	resolved, err := filepath.EvalSymlinks(workspace)
	if err != nil || resolved != r.Workspace {
		return ErrUnavailable
	}
	return nil
}

func (s *Service) Status(target device.Identity, sessionID, id string) (Snapshot, error) {
	item, err := s.lookup(id)
	if err != nil {
		return Snapshot{}, err
	}
	item.mu.Lock()
	defer item.mu.Unlock()
	if err := s.check(item, target, sessionID); err != nil {
		return Snapshot{}, err
	}
	return snapshot(item.record), nil
}

func (s *Service) Cancel(target device.Identity, sessionID, id string) error {
	item, err := s.lookup(id)
	if errors.Is(err, ErrNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	item.mu.Lock()
	defer item.mu.Unlock()
	if item.record.Target != target || item.record.SessionID != sessionID {
		return ErrNotFound
	}
	return s.remove(item)
}

// remove 先持久关闭槽位；删除失败时保留记录，后台回收可继续。
func (s *Service) remove(item *slot) error {
	r := item.record
	s.mu.Lock()
	current := s.slots[r.UploadID] == item
	s.mu.Unlock()
	if !current {
		return nil
	}
	if r.State != "cancelled" {
		r.State = "cancelled"
		if err := s.save(r); err != nil {
			return err
		}
		item.record = r
	}
	if err := removePublished(r); err != nil {
		return err
	}
	if err := os.RemoveAll(filepath.Join(s.root, r.UploadID)); err != nil {
		return err
	}
	s.mu.Lock()
	delete(s.slots, r.UploadID)
	s.mu.Unlock()
	return nil
}

// Cleanup 不等待正在收发的槽位，慢上传不会阻塞其他槽位的创建。
func (s *Service) Cleanup() error {
	s.mu.Lock()
	items := make([]*slot, 0, len(s.slots))
	for _, item := range s.slots {
		items = append(items, item)
	}
	s.mu.Unlock()
	var result error
	for _, item := range items {
		if !item.mu.TryLock() {
			continue
		}
		if item.record.State == "cancelled" || !s.now().Before(item.record.ExpiresAt) || s.workspace(item.record.SessionID) == "" {
			result = errors.Join(result, s.remove(item))
		}
		item.mu.Unlock()
	}
	return result
}

func (s *Service) cleanupAndLog() {
	if err := s.Cleanup(); err != nil && s.log != nil {
		s.log("upload cleanup: " + err.Error())
	}
}

func (s *Service) stream(ctx context.Context) (func(), error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	select {
	case s.streams <- struct{}{}:
		return func() { <-s.streams }, nil
	default:
		return nil, ErrBusy
	}
}

// SourceSession identifies a completed chat upload only for its bound device and account.
func (s *Service) SourceSession(target device.Identity, id string) (string, error) {
	item, e := s.lookup(id)
	if e != nil {
		return "", e
	}
	item.mu.Lock()
	defer item.mu.Unlock()
	sid := item.record.SessionID
	if e = s.check(item, target, sid); e != nil {
		return "", e
	}
	if item.record.Purpose != "" {
		return "", ErrInvalid
	}
	return sid, nil
}
