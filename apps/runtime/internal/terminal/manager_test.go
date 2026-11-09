// [INPUT]: 依赖受控启动屏障、真实关闭状态和会话目录。
// [OUTPUT]: 验证创建删除竞态、关闭重试、历史缺口与长期实例记录上限。
// [POS]: 业务生命周期门禁；隔离网络等待与进程所有权。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package terminal

import (
	"context"
	"errors"
	"io"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/terminal/pty"
	"github.com/google/uuid"
)

type fakeBackend struct {
	starts  atomic.Int32
	gate    <-chan struct{}
	process *fakeProcess
}

func (*fakeBackend) Name() string     { return "test" }
func (*fakeBackend) Available() error { return nil }
func (b *fakeBackend) Start(context.Context, pty.Config) (pty.Process, error) {
	b.starts.Add(1)
	if b.gate != nil {
		<-b.gate
	}
	if b.process != nil {
		return b.process, nil
	}
	return newFakeProcess(), nil
}

type fakeProcess struct {
	reader *io.PipeReader
	writer *io.PipeWriter
	done   chan struct{}
	once   sync.Once
	fail   atomic.Bool
}

func newFakeProcess() *fakeProcess {
	r, w := io.Pipe()
	return &fakeProcess{reader: r, writer: w, done: make(chan struct{})}
}
func (p *fakeProcess) Read(data []byte) (int, error)                     { return p.reader.Read(data) }
func (p *fakeProcess) Write(_ context.Context, data []byte) (int, error) { return len(data), nil }
func (p *fakeProcess) Resize(pty.Size) error                             { return nil }
func (p *fakeProcess) Wait() (int, error)                                { <-p.done; return 0, nil }
func (p *fakeProcess) Close(context.Context) error {
	if p.fail.Load() {
		return pty.ErrCleanup
	}
	p.once.Do(func() { _ = p.writer.Close(); close(p.done) })
	return nil
}

type fakeVirtual struct{}

func (fakeVirtual) Write([]byte) ([][]byte, error)                     { return nil, nil }
func (fakeVirtual) Resize(context.Context, pty.Size) ([][]byte, error) { return nil, nil }
func (fakeVirtual) Flush() ([][]byte, error)                           { return nil, nil }
func (fakeVirtual) Close()                                             {}

func newTestManager(t *testing.T, backend pty.Backend) *Manager {
	t.Helper()
	directory := t.TempDir()
	m, err := New(Options{Backend: backend, Lookup: func(id string) (Session, error) { return Session{ID: id, Cwd: directory, Title: id}, nil }, virtual: func(context.Context, pty.Size) (emulator, error) { return fakeVirtual{}, nil }})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
		defer cancel()
		if err := m.Shutdown(ctx); err != nil {
			t.Error(err)
		}
	})
	return m
}

func TestFailedEmulatorIsNilAndDoesNotStartAProcess(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	value, err := newEmulator(ctx, pty.Size{Cols: 80, Rows: 24})
	if err == nil || value != nil {
		t.Fatalf("failed constructor published a typed nil: %T %v", value, err)
	}
	backend := &fakeBackend{}
	m := newTestManager(t, backend)
	m.options.virtual = func(context.Context, pty.Size) (emulator, error) {
		return newEmulator(ctx, pty.Size{Cols: 80, Rows: 24})
	}
	if _, err := m.Open(request(m, "session", 0)); err != nil {
		t.Fatal(err)
	}
	state := awaitState(t, m, "session", "failed")
	if state.LastError != "terminal_protocol_failed" || backend.starts.Load() != 0 || m.List().ActiveCount != 0 {
		t.Fatalf("failed VT retained a process or quota: %+v", state)
	}
}
func request(m *Manager, session string, revision uint64) OpenRequest {
	return OpenRequest{RuntimeInstanceID: m.id, SessionID: session, TerminalID: uuid.NewString(), ExpectedRevision: revision, Size: pty.Size{Cols: 80, Rows: 24}}
}
func identity(m *Manager, r OpenRequest) Identity {
	return Identity{RuntimeInstanceID: m.id, SessionID: r.SessionID, TerminalID: r.TerminalID}
}
func awaitState(t *testing.T, m *Manager, session, state string) State {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		s, err := m.Get(session)
		if err != nil {
			t.Fatal(err)
		}
		if s.State == state {
			return s
		}
		time.Sleep(time.Millisecond)
	}
	s, _ := m.Get(session)
	t.Fatalf("state=%+v, want=%s", s, state)
	return State{}
}

func TestConcurrentCreateAndLostResultReuseOneProcess(t *testing.T) {
	backend := &fakeBackend{}
	m := newTestManager(t, backend)
	r := request(m, "session", 0)
	var wg sync.WaitGroup
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := m.Open(r); err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	awaitState(t, m, "session", "running")
	if backend.starts.Load() != 1 {
		t.Fatalf("spawn count=%d", backend.starts.Load())
	}
	other := request(m, "session", 0)
	if _, err := m.Open(other); err == nil {
		t.Fatal("stale concurrent create accepted")
	}
	if _, err := m.Close(identity(m, r)); err != nil {
		t.Fatal(err)
	}
	closed := awaitState(t, m, "session", "closed")
	if _, err := m.Open(r); err != nil {
		t.Fatal(err)
	}
	if backend.starts.Load() != 1 {
		t.Fatal("old open revived process")
	}
	next := request(m, "session", closed.SlotRevision)
	if _, err := m.Open(next); err != nil {
		t.Fatal(err)
	}
	awaitState(t, m, "session", "running")
	if _, err := m.Close(identity(m, r)); err != nil {
		t.Fatal(err)
	}
	if got, _ := m.Get("session"); got.TerminalID != next.TerminalID || got.State != "running" {
		t.Fatalf("old close affected successor: %+v", got)
	}
}

func TestDeleteWaitsForLateStartAndBlocksAnotherCreate(t *testing.T) {
	gate := make(chan struct{})
	p := newFakeProcess()
	backend := &fakeBackend{gate: gate, process: p}
	m := newTestManager(t, backend)
	r := request(m, "session", 0)
	if _, err := m.Open(r); err != nil {
		t.Fatal(err)
	}
	for backend.starts.Load() == 0 {
		time.Sleep(time.Millisecond)
	}
	deleted := make(chan error, 1)
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
		defer cancel()
		deleted <- m.BeginDelete(ctx, "session")
	}()
	s := awaitState(t, m, "session", "closing")
	if !s.Deleting {
		t.Fatal("delete admission was not recorded")
	}
	if _, err := m.Open(request(m, "session", s.SlotRevision)); err == nil {
		t.Fatal("created while deleting")
	}
	select {
	case <-deleted:
		t.Fatal("delete returned before startup resolved")
	default:
	}
	close(gate)
	if err := <-deleted; err != nil {
		t.Fatal(err)
	}
	select {
	case <-p.done:
	default:
		t.Fatal("late process survived delete")
	}
	if m.List().ActiveCount != 0 {
		t.Fatal("cleanup did not release active quota")
	}
	m.Forget("session")
	if _, err := m.Open(r); err == nil {
		t.Fatal("old request recreated deleted slot")
	}
}

func TestStartingCleanupUsesTheSameDeadlineAndRetainsQuotaUntilLateResult(t *testing.T) {
	gate := make(chan struct{})
	backend := &fakeBackend{gate: gate}
	m := newTestManager(t, backend)
	var release sync.Once
	t.Cleanup(func() { release.Do(func() { close(gate) }) })
	r := request(m, "session", 0)
	if _, err := m.Open(r); err != nil {
		t.Fatal(err)
	}
	for backend.starts.Load() == 0 {
		time.Sleep(time.Millisecond)
	}
	deleted := make(chan error, 1)
	go func() { deleted <- m.BeginDelete(t.Context(), "session") }()
	select {
	case err := <-deleted:
		if err == nil {
			t.Fatal("unconfirmed start was treated as deleted")
		}
	case <-time.After(pty.CloseTimeout + time.Second):
		t.Fatal("starting wait did not consume cleanup deadline")
	}
	if list := m.List(); list.ActiveCount != 1 || list.Items[0].LastError != "terminal_cleanup_failed" {
		t.Fatalf("late process lost its cleanup slot: %+v", list)
	}
	release.Do(func() { close(gate) })
	awaitState(t, m, "session", "closed")
	if err := m.BeginDelete(t.Context(), "session"); err != nil || m.List().ActiveCount != 0 {
		t.Fatalf("late startup could not complete cleanup: %v", err)
	}
}

func TestUnconfirmedCleanupKeepsQuotaAndCanRetry(t *testing.T) {
	p := newFakeProcess()
	p.fail.Store(true)
	m := newTestManager(t, &fakeBackend{process: p})
	r := request(m, "session", 0)
	if _, err := m.Open(r); err != nil {
		t.Fatal(err)
	}
	awaitState(t, m, "session", "running")
	if _, err := m.Close(identity(m, r)); err != nil {
		t.Fatal(err)
	}
	m.mu.Lock()
	done := m.instances[r.TerminalID].cleanupDone
	m.mu.Unlock()
	<-done
	if list := m.List(); list.ActiveCount != 1 || list.Items[0].LastError != "terminal_cleanup_failed" {
		t.Fatalf("lost unconfirmed process: %+v", list)
	}
	p.fail.Store(false)
	if _, err := m.Close(identity(m, r)); err != nil {
		t.Fatal(err)
	}
	awaitState(t, m, "session", "closed")
	if m.List().ActiveCount != 0 {
		t.Fatal("confirmed retry retained quota")
	}
}

func TestActiveQuotaCanBeLocatedAndReleased(t *testing.T) {
	m := newTestManager(t, &fakeBackend{})
	var first OpenRequest
	for i := range MaxTerminals {
		r := request(m, uuid.NewString(), 0)
		if i == 0 {
			first = r
		}
		if _, err := m.Open(r); err != nil {
			t.Fatal(err)
		}
	}
	_, err := m.Open(request(m, "ninth", 0))
	var coded *Error
	if !errors.As(err, &coded) || coded.Resource != "active_terminals" {
		t.Fatalf("quota error: %v", err)
	}
	if list := m.List(); len(list.Items) != MaxTerminals {
		t.Fatalf("active terminals missing: %+v", list)
	}
	if _, err := m.Close(identity(m, first)); err != nil {
		t.Fatal(err)
	}
	awaitState(t, m, first.SessionID, "closed")
	if _, err := m.Open(request(m, "ninth", 0)); err != nil {
		t.Fatal(err)
	}
}

func TestCacheGapIsExplicitAndSlotSurvivesExpiry(t *testing.T) {
	m := newTestManager(t, &fakeBackend{})
	r := request(m, "session", 0)
	if _, err := m.Open(r); err != nil {
		t.Fatal(err)
	}
	awaitState(t, m, "session", "running")
	m.mu.Lock()
	term := m.instances[r.TerminalID]
	for range MaxOutputEvents + 2 {
		m.append(term, Event{Type: "output", Data: []byte("x")})
	}
	m.mu.Unlock()
	if _, _, _, err := m.Read(identity(m, r), 0, 1); err == nil {
		t.Fatal("history gap was ignored")
	}
	if _, err := m.Close(identity(m, r)); err != nil {
		t.Fatal(err)
	}
	before := awaitState(t, m, "session", "closed")
	m.mu.Lock()
	term.ended = time.Now().Add(-2 * OutputRetention)
	m.mu.Unlock()
	after, err := m.Get("session")
	if err != nil {
		t.Fatal(err)
	}
	if after.State != "closed" || after.SlotRevision != before.SlotRevision || after.TerminalID != r.TerminalID {
		t.Fatalf("expired cache reset slot: %+v", after)
	}
}

func TestUnknownSessionsDoNotAllocateSlots(t *testing.T) {
	m := newTestManager(t, &fakeBackend{})
	m.options.Lookup = func(string) (Session, error) { return Session{}, failure("terminal_not_found") }
	for range 100 {
		session := uuid.NewString()
		if _, err := m.Open(request(m, session, 0)); err == nil {
			t.Fatal("unknown session opened")
		}
		if err := m.BeginDelete(t.Context(), session); err != nil {
			t.Fatal(err)
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if len(m.slots) != 0 || len(m.instances) != 0 {
		t.Fatal("invalid requests left persistent metadata")
	}
}

func TestRetainedInstancesAreBoundedWithoutRevivingExpiredRequests(t *testing.T) {
	backend := &fakeBackend{}
	m := newTestManager(t, backend)
	var revision uint64
	var first, last OpenRequest
	for i := range MaxRetainedTerminals + 10 {
		r := request(m, "session", revision)
		if i == 0 {
			first = r
		}
		last = r
		if _, err := m.Open(r); err != nil {
			t.Fatal(err)
		}
		awaitState(t, m, "session", "running")
		if _, err := m.Close(identity(m, r)); err != nil {
			t.Fatal(err)
		}
		revision = awaitState(t, m, "session", "closed").SlotRevision
	}
	m.mu.Lock()
	unbounded := len(m.instances) > MaxRetainedTerminals || m.instances[first.TerminalID] != nil
	resources := false
	for _, term := range m.instances {
		if term.process != nil || term.virtual != nil || len(term.config.Env) != 0 {
			resources = true
		}
		term.ended = time.Now().Add(-2 * OutputRetention)
	}
	m.mu.Unlock()
	if unbounded || resources {
		t.Fatalf("retained objects: unbounded=%v nativeResources=%v", unbounded, resources)
	}
	state, err := m.Get("session")
	if err != nil || state.State != "closed" || state.SlotRevision != revision || state.TerminalID != last.TerminalID || state.FirstSeq != state.LastSeq+1 {
		t.Fatalf("lost final slot after expiry: %+v %v", state, err)
	}
	m.mu.Lock()
	remaining := len(m.instances)
	m.mu.Unlock()
	if remaining != 0 {
		t.Fatal("expired full instance retained")
	}
	starts := backend.starts.Load()
	if _, err := m.Open(first); err == nil {
		t.Fatal("expired old request accepted as a new start")
	}
	if got, err := m.Open(last); err != nil || got.State != "closed" {
		t.Fatalf("last slot lost idempotent result: %+v %v", got, err)
	}
	if _, err := m.Close(identity(m, last)); err != nil {
		t.Fatal(err)
	}
	if backend.starts.Load() != starts {
		t.Fatal("expired retry restarted shell")
	}
}

func TestZeroByteSizeEventsHaveAProfileWideBudget(t *testing.T) {
	m := newTestManager(t, &fakeBackend{})
	var first OpenRequest
	for i := range MaxTotalOutputEvents/MaxOutputEvents + 2 {
		r := request(m, uuid.NewString(), 0)
		if i == 0 {
			first = r
		}
		if _, err := m.Open(r); err != nil {
			t.Fatal(err)
		}
		awaitState(t, m, r.SessionID, "running")
		m.mu.Lock()
		for range MaxOutputEvents {
			m.append(m.instances[r.TerminalID], Event{Type: "size", Cols: 80, Rows: 24})
		}
		m.mu.Unlock()
		if _, err := m.Close(identity(m, r)); err != nil {
			t.Fatal(err)
		}
		awaitState(t, m, r.SessionID, "closed")
	}
	m.mu.Lock()
	count, bytes := m.cacheEvents, m.cacheBytes
	m.mu.Unlock()
	if count > MaxTotalOutputEvents || bytes != 0 {
		t.Fatalf("metadata-only events bypassed profile budget: count=%d bytes=%d", count, bytes)
	}
	if _, _, _, err := m.Read(identity(m, first), 0, 1); err == nil {
		t.Fatal("eviction silently skipped old size events")
	}
}

func TestSlowLookupDoesNotHoldGlobalLockAndDeletionRejectsLateAdmission(t *testing.T) {
	backend := &fakeBackend{}
	m := newTestManager(t, backend)
	if _, err := m.Open(request(m, "other", 0)); err != nil {
		t.Fatal(err)
	}
	awaitState(t, m, "other", "running")
	lookup := m.options.Lookup
	entered, gate := make(chan struct{}), make(chan struct{})
	var first atomic.Bool
	var release sync.Once
	t.Cleanup(func() { release.Do(func() { close(gate) }) })
	m.options.Lookup = func(id string) (Session, error) {
		if id == "slow" && first.CompareAndSwap(false, true) {
			close(entered)
			<-gate
		}
		return lookup(id)
	}
	opened := make(chan error, 1)
	go func() { _, err := m.Open(request(m, "slow", 0)); opened <- err }()
	<-entered
	progress := make(chan error, 1)
	go func() {
		if _, err := m.Get("other"); err != nil {
			progress <- err
			return
		}
		progress <- m.BeginDelete(t.Context(), "slow")
	}()
	select {
	case err := <-progress:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(time.Second):
		t.Fatal("slow lookup blocked unrelated terminal or deletion admission")
	}
	release.Do(func() { close(gate) })
	if err := <-opened; err == nil || backend.starts.Load() != 1 {
		t.Fatal("late lookup created a process after deletion admission")
	}
}

func TestSlowConfigurationDoesNotBlockQueriesAndCanBeCancelled(t *testing.T) {
	backend := &fakeBackend{}
	m := newTestManager(t, backend)
	if _, err := m.Open(request(m, "other", 0)); err != nil {
		t.Fatal(err)
	}
	awaitState(t, m, "other", "running")
	entered, gate := make(chan struct{}), make(chan struct{})
	var release sync.Once
	t.Cleanup(func() { release.Do(func() { close(gate) }) })
	m.options.Config = func(session Session, size pty.Size) (pty.Config, error) {
		close(entered)
		<-gate
		return defaultConfig(session, size)
	}
	r := request(m, "slow", 0)
	opened := make(chan error, 1)
	go func() { _, err := m.Open(r); opened <- err }()
	<-entered
	progress := make(chan error, 1)
	go func() {
		if _, err := m.Get("other"); err != nil {
			progress <- err
			return
		}
		_, err := m.Close(identity(m, r))
		progress <- err
	}()
	select {
	case err := <-progress:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(time.Second):
		t.Fatal("shell discovery held the terminal state lock")
	}
	release.Do(func() { close(gate) })
	if err := <-opened; err != nil {
		t.Fatal(err)
	}
	awaitState(t, m, "slow", "closed")
	if backend.starts.Load() != 1 {
		t.Fatal("cancelled configuration later launched a shell")
	}
}

func TestConfigurationFailureRetainsTheAcceptedTerminalIdentity(t *testing.T) {
	backend := &fakeBackend{}
	m := newTestManager(t, backend)
	m.options.Config = func(Session, pty.Size) (pty.Config, error) { return pty.Config{}, errors.New("shell missing") }
	r := request(m, "session", 0)
	if _, err := m.Open(r); err != nil {
		t.Fatal(err)
	}
	failed := awaitState(t, m, "session", "failed")
	m.options.Config = defaultConfig
	if state, err := m.Open(r); err != nil || state.State != "failed" || backend.starts.Load() != 0 {
		t.Fatalf("retry changed a recorded startup failure: %+v %v", state, err)
	}
	if _, err := m.Open(request(m, "session", failed.SlotRevision)); err != nil {
		t.Fatal(err)
	}
	awaitState(t, m, "session", "running")
}

func TestMultipleTerminalSlotsShareSessionButNotLifecycle(t *testing.T) {
	m := newTestManager(t, &fakeBackend{})
	first, second := request(m, "same-session", 0), request(m, "same-session", 0)
	second.Slot = 1
	for _, r := range []OpenRequest{first, second} {
		if _, err := m.Open(r); err != nil {
			t.Fatal(err)
		}
	}
	waitSlot := func(index uint32, phase string) State {
		t.Helper()
		deadline := time.Now().Add(5 * time.Second)
		for time.Now().Before(deadline) {
			state, err := m.Get("same-session", index)
			if err != nil {
				t.Fatal(err)
			}
			if state.State == phase {
				return state
			}
			time.Sleep(time.Millisecond)
		}
		t.Fatalf("slot %d did not reach %s", index, phase)
		return State{}
	}
	waitSlot(0, "running")
	waitSlot(1, "running")
	if list := m.List(); list.ActiveCount != 2 || len(list.Items) != 2 {
		t.Fatalf("independent terminals missing: %+v", list)
	}
	if _, err := m.Close(identity(m, second)); err != nil {
		t.Fatal(err)
	}
	closed := waitSlot(1, "closed")
	waitSlot(0, "running")
	second = request(m, "same-session", closed.SlotRevision)
	second.Slot = 1
	if _, err := m.Open(second); err != nil {
		t.Fatal(err)
	}
	waitSlot(1, "running")
	if _, err := m.Open(second); err != nil {
		t.Fatal(err)
	}
	if m.List().ActiveCount != 2 {
		t.Fatal("idempotent open duplicated terminal")
	}
	if err := m.BeginDelete(context.Background(), "same-session"); err != nil {
		t.Fatal(err)
	}
	if m.List().ActiveCount != 0 {
		t.Fatal("session deletion leaked a terminal")
	}
	third := request(m, "same-session", 0)
	third.Slot = 2
	if _, err := m.Open(third); err == nil {
		t.Fatal("new slot bypassed deletion gate")
	}
	third.Slot = MaxTerminals
	if _, err := m.Open(third); err == nil {
		t.Fatal("out-of-range slot accepted")
	}
	if _, err := m.Get("same-session", MaxTerminals); err == nil {
		t.Fatal("out-of-range lookup accepted")
	}
}
