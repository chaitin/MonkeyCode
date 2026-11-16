// [INPUT]: 依赖持久操作记录、已验证设备身份和 runtime 生命周期。
// [OUTPUT]: 提供同步或立即返回的持久受理、共享等待、会话和消息映射与结果查询。
// [POS]: 会话等业务的持久受理边界；连接取消不取消已受理执行。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package operation

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

const maxActiveOperations = 64

type flight struct {
	record Record
	done   chan struct{}
}

type Service struct {
	root      string
	owner     string
	mu        sync.Mutex
	active    map[string]*flight
	ctx       context.Context
	cancel    context.CancelFunc
	closing   bool
	wg        sync.WaitGroup
	writeFile func(string, []byte) error
}

func New(profile, owner string) *Service {
	owner = strings.ToLower(owner)
	ctx, cancel := context.WithCancel(context.Background())
	return &Service{root: recordRoot(profile, owner), owner: owner, ctx: ctx, cancel: cancel, active: map[string]*flight{}, writeFile: store.WriteDurable}
}

// Attempt 只能由已受理任务持有；检查点失败时不得继续向引擎提交。
type Attempt struct {
	service *Service
	flight  *flight
}

func (a *Attempt) BindSession(id string) error {
	return a.bind(id, "")
}

// BindMessage 在业务写入前保存队列消息归属；出队后仍可由操作查询找回。
func (a *Attempt) BindMessage(sessionID, messageID string) error {
	if !sessionPattern.MatchString(messageID) {
		return jsonrpc.InvalidParams("invalid_id")
	}
	return a.bind(sessionID, messageID)
}

func (a *Attempt) bind(id, messageID string) error {
	if !sessionPattern.MatchString(id) {
		return jsonrpc.InvalidParams("invalid_sessionId")
	}
	s := a.service
	s.mu.Lock()
	defer s.mu.Unlock()
	f := a.flight
	if s.active[f.record.OperationID] != f || s.closing {
		return context.Canceled
	}
	if f.record.SessionID != "" && f.record.SessionID != id {
		return jsonrpc.InvalidParams("idempotency_conflict")
	}
	if messageID != "" && f.record.ClientMessageID != "" && f.record.ClientMessageID != messageID {
		return jsonrpc.InvalidParams("idempotency_conflict")
	}
	next := f.record
	next.SessionID, next.UpdatedAt = id, time.Now().UTC().Format(time.RFC3339Nano)
	if messageID != "" {
		next.ClientMessageID = messageID
	}
	if err := s.write(&next); err != nil {
		return err
	}
	f.record = next
	return nil
}

func (s *Service) Execute(wait context.Context, request Request, run func(context.Context, *Attempt) (any, error)) (json.RawMessage, error) {
	return s.ExecuteReserved(wait, request, run, nil)
}

// ExecuteReserved 接管调用方的预算；拒绝或复用时释放，新任务在实际结束后释放。
func (s *Service) ExecuteReserved(wait context.Context, request Request, run func(context.Context, *Attempt) (any, error), release func()) (json.RawMessage, error) {
	f, err := s.start(wait, request, run, release)
	if err != nil {
		return nil, err
	}
	select {
	case <-f.done:
		return result(&f.record)
	case <-wait.Done():
		return nil, wait.Err()
	}
}

// AcceptReserved 在受理落盘后立即返回；执行与 ExecuteReserved 共用去重和预算。
func (s *Service) AcceptReserved(wait context.Context, request Request, run func(context.Context, *Attempt) (any, error), release func()) (*Record, error) {
	f, err := s.start(wait, request, run, release)
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	target, id := f.record.Target, f.record.OperationID
	s.mu.Unlock()
	return s.Get(target, id)
}

func (s *Service) start(wait context.Context, request Request, run func(context.Context, *Attempt) (any, error), release func()) (*flight, error) {
	if release == nil {
		release = func() {}
	}
	request, err := normalizeRequest(request, s.owner)
	if err != nil {
		release()
		return nil, err
	}
	s.mu.Lock()
	f, err := s.accept(wait, request)
	s.mu.Unlock()
	if err != nil {
		release()
		return nil, err
	}
	if f.start {
		go func() { defer release(); s.run(f.flight, run) }()
	} else {
		release()
	}
	return f.flight, nil
}

type acceptance struct {
	flight *flight
	start  bool
}

func (s *Service) accept(wait context.Context, request Request) (acceptance, error) {
	if err := wait.Err(); err != nil {
		return acceptance{}, err
	}
	if s.closing {
		return acceptance{}, jsonrpc.InvalidRequest("runtime_unavailable")
	}
	if f := s.active[request.OperationID]; f != nil {
		if f.record.Request != request {
			return acceptance{}, jsonrpc.InvalidParams("idempotency_conflict")
		}
		return acceptance{flight: f}, nil
	}
	record, err := s.read(request.OperationID)
	if err != nil {
		return acceptance{}, err
	}
	if record != nil {
		if record.Request != request {
			return acceptance{}, jsonrpc.InvalidParams("idempotency_conflict")
		}
		if record.State == Accepted || record.State == Running {
			value := unknownRecord(*record)
			record = &value
		}
		f := &flight{record: *record, done: make(chan struct{})}
		close(f.done)
		return acceptance{flight: f}, nil
	}
	if len(s.active) >= maxActiveOperations {
		return acceptance{}, jsonrpc.InvalidRequest("operations_busy")
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	f := &flight{record: Record{Version: 1, Request: request, State: Accepted, AcceptedAt: now, UpdatedAt: now}, done: make(chan struct{})}
	if err := s.write(&f.record); err != nil {
		return acceptance{}, err
	}
	s.active[request.OperationID] = f
	s.wg.Add(1)
	return acceptance{flight: f, start: true}, nil
}

func (s *Service) run(f *flight, run func(context.Context, *Attempt) (any, error)) {
	defer s.wg.Done()
	s.mu.Lock()
	next := f.record
	next.State, next.UpdatedAt = Running, time.Now().UTC().Format(time.RFC3339Nano)
	err := s.ctx.Err()
	if err == nil {
		err = s.write(&next)
	}
	if err == nil {
		f.record = next
	}
	s.mu.Unlock()
	var value any
	if err == nil {
		value, err = run(s.ctx, &Attempt{service: s, flight: f})
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	next = f.record
	next.UpdatedAt = time.Now().UTC().Format(time.RFC3339Nano)
	if err == nil {
		next.Result, err = json.Marshal(value)
	}
	if err == nil {
		next.State = Completed
	} else if errors.Is(err, ErrUnknown) || errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		next = unknownRecord(next)
	} else {
		next.State, next.Result, next.Error = Failed, nil, jsonrpc.AsError(err)
	}
	if err := s.write(&next); err != nil {
		next = unknownRecord(next)
	}
	f.record = next
	delete(s.active, f.record.OperationID)
	close(f.done)
}

// Get 在重启后的未完成记录上返回未知状态，不把磁盘记录当成可重放任务。
func (s *Service) Get(target device.Identity, id string) (*Record, error) {
	var err error
	id, err = NormalizeID(id)
	if err != nil {
		return nil, err
	}
	target, err = target.Normalized()
	if err != nil || target.UserID != s.owner {
		return nil, jsonrpc.InvalidRequest("permission_denied")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	var record *Record
	if f := s.active[id]; f != nil {
		value := f.record
		record = &value
	} else {
		record, err = s.read(id)
		if err != nil {
			return nil, err
		}
		if record != nil && (record.State == Accepted || record.State == Running) {
			value := unknownRecord(*record)
			record = &value
		}
	}
	if record == nil || record.Target != target {
		return nil, jsonrpc.ResourceNotFound(id)
	}
	// 结果不向调用方共享可写的 RawMessage 或 Error.Data。
	data, err := json.Marshal(record)
	if err != nil {
		return nil, err
	}
	var copied Record
	if err := json.Unmarshal(data, &copied); err != nil {
		return nil, err
	}
	return &copied, nil
}

func (s *Service) Close(ctx context.Context) {
	s.mu.Lock()
	s.closing = true
	s.cancel()
	s.mu.Unlock()
	done := make(chan struct{})
	go func() { s.wg.Wait(); close(done) }()
	select {
	case <-done:
	case <-ctx.Done():
	}
}
