// [INPUT]: 依赖活动终端、视图恢复记录、原生写入屏障和连接配额。
// [OUTPUT]: 验证满额替换、接管屏障、拒绝后的输入序号、关闭中断重排及旧回调隔离。
// [POS]: 多客户端终端仲裁回归，不通过断开所有观察端规避竞争。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package terminal

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/terminal/pty"
	"github.com/google/uuid"
)

func readyConnection(t *testing.T, m *Manager, request OpenRequest, mode string) (*Connection, AttachRequest) {
	t.Helper()
	c, err := m.Reserve(Peer{Subject: "owner", Name: "Desktop", Allowed: func() bool { return true }}, false)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(c.Close)
	attach := AttachRequest{Type: "attach", Identity: identity(m, request), ViewID: uuid.NewString(), ViewGeneration: 1, Mode: mode}
	if _, err := c.Attach(attach); err != nil {
		t.Fatal(err)
	}
	m.mu.Lock()
	c.replaySent = true
	c.lastSent = c.replayTo
	m.mu.Unlock()
	if err := c.Ack(c.replayTo); err != nil {
		t.Fatal(err)
	}
	return c, attach
}

func TestFullAttachmentsCanReplaceAndRecoverLostConfirmation(t *testing.T) {
	m := newTestManager(t, &fakeBackend{})
	a, b := request(m, "a", 0), request(m, "b", 0)
	for _, r := range []OpenRequest{a, b} {
		if _, err := m.Open(r); err != nil {
			t.Fatal(err)
		}
		awaitState(t, m, r.SessionID, "running")
	}
	var original *Connection
	var restore AttachRequest
	for i := range MaxAttachments {
		r := a
		if i >= MaxPerTerminal {
			r = b
		}
		c, attach := readyConnection(t, m, r, "control-if-free")
		if i == 0 {
			original, restore = c, attach
		}
	}
	peer := Peer{Subject: "owner", Allowed: func() bool { return true }}
	if _, err := m.Reserve(peer, false); err == nil {
		t.Fatal("ordinary connection bypassed quota")
	}
	replacement, err := m.Reserve(peer, true)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(replacement.Close)
	restore.ViewGeneration++
	if _, err := replacement.Attach(restore); err != nil {
		t.Fatal(err)
	}
	if original.ctx.Err() == nil {
		t.Fatal("replaced attachment remains authorized")
	}
	if _, err := m.Reserve(peer, true); err == nil {
		t.Fatal("unclosed old socket did not retain candidate budget")
	}
	original.Close()
	state, _ := m.Get("a")
	if state.Controller == nil || state.Controller.AttachmentID != replacement.ID {
		t.Fatalf("old callback released new controller: %+v", state)
	}
	// 模拟 attached 响应丢失：客户端只有发送前保存的视图标识及代次。
	again, err := m.Reserve(peer, true)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(again.Close)
	restore.ViewGeneration++
	if _, err := again.Attach(restore); err != nil {
		t.Fatal(err)
	}
	replacement.Close()
	m.mu.Lock()
	count := m.regular
	candidate := m.candidate
	m.mu.Unlock()
	if count != MaxAttachments || candidate != nil {
		t.Fatalf("replacement leaked quota: %d %p", count, candidate)
	}
}

type blockedInputProcess struct {
	*fakeProcess
	started, finish chan struct{}
	once            sync.Once
	mu              sync.Mutex
	written         [][]byte
}

func (p *blockedInputProcess) Write(ctx context.Context, data []byte) (int, error) {
	first := false
	p.once.Do(func() { first = true; close(p.started) })
	if first {
		select {
		case <-p.finish:
		case <-ctx.Done():
			return 0, ctx.Err()
		}
	}
	p.mu.Lock()
	p.written = append(p.written, append([]byte(nil), data...))
	p.mu.Unlock()
	return len(data), nil
}

type singleBackend struct{ process pty.Process }

func (singleBackend) Name() string                                             { return "single" }
func (singleBackend) Available() error                                         { return nil }
func (b singleBackend) Start(context.Context, pty.Config) (pty.Process, error) { return b.process, nil }

func TestTakeoverWaitsForInflightInputAndDiscardsOldQueue(t *testing.T) {
	p := &blockedInputProcess{fakeProcess: newFakeProcess(), started: make(chan struct{}), finish: make(chan struct{})}
	m := newTestManager(t, singleBackend{p})
	r := request(m, "session", 0)
	if _, err := m.Open(r); err != nil {
		t.Fatal(err)
	}
	awaitState(t, m, "session", "running")
	a, _ := readyConnection(t, m, r, "control-if-free")
	b, _ := readyConnection(t, m, r, "observe")
	state, _ := m.Get("session")
	if err := a.Input(1, state.ControlGeneration, []byte("entered")); err != nil {
		t.Fatal(err)
	}
	<-p.started
	if err := a.Input(2, state.ControlGeneration, []byte("discard")); err != nil {
		t.Fatal(err)
	}
	claimed := make(chan error, 1)
	go func() { _, err := b.Claim(context.Background(), state.ControlGeneration); claimed <- err }()
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		s, _ := m.Get("session")
		if s.ControlPending {
			break
		}
		time.Sleep(time.Millisecond)
	}
	select {
	case <-claimed:
		t.Fatal("takeover confirmed while OS write was pending")
	default:
	}
	close(p.finish)
	if err := <-claimed; err != nil {
		t.Fatal(err)
	}
	if a.ctx.Err() != nil {
		t.Fatal("old controller lost observer connection")
	}
	if err := a.Input(3, state.ControlGeneration, []byte("old")); err == nil {
		t.Fatal("stale input accepted")
	}
	current, _ := m.Get("session")
	if err := b.Input(1, current.ControlGeneration, []byte("new")); err != nil {
		t.Fatal(err)
	}
	deadline = time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		p.mu.Lock()
		count := len(p.written)
		p.mu.Unlock()
		if count == 2 {
			break
		}
		time.Sleep(time.Millisecond)
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if len(p.written) != 2 || string(p.written[0]) != "entered" || string(p.written[1]) != "new" {
		t.Fatalf("wrong writes: %q", p.written)
	}
}

func TestReplyBeforeReplayBoundaryDoesNotEnableInput(t *testing.T) {
	m := newTestManager(t, &fakeBackend{})
	r := request(m, "session", 0)
	if _, err := m.Open(r); err != nil {
		t.Fatal(err)
	}
	awaitState(t, m, "session", "running")
	c, err := m.Reserve(Peer{Subject: "owner", Allowed: func() bool { return true }}, false)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	result, err := c.Attach(AttachRequest{Type: "attach", Identity: identity(m, r), ViewID: uuid.NewString(), ViewGeneration: 1, Mode: "control-if-free"})
	if err != nil {
		t.Fatal(err)
	}
	if err := c.Ack(0); err != nil {
		t.Fatal(err)
	}
	if err := c.Input(1, result.ControlGeneration, []byte("too early")); err == nil {
		t.Fatal("input allowed before replay marker")
	}
}

func TestRejectedInputDoesNotBreakReclaimedControl(t *testing.T) {
	m := newTestManager(t, &fakeBackend{})
	r := request(m, "session", 0)
	if _, err := m.Open(r); err != nil {
		t.Fatal(err)
	}
	awaitState(t, m, r.SessionID, "running")
	a, _ := readyConnection(t, m, r, "control-if-free")
	b, _ := readyConnection(t, m, r, "observe")
	before, _ := m.Get(r.SessionID)
	if _, err := b.Claim(t.Context(), before.ControlGeneration); err != nil {
		t.Fatal(err)
	}
	if err := a.Input(1, before.ControlGeneration, []byte("late")); errorCode(err) != "terminal_control_changed" {
		t.Fatalf("stale input was not rejected: %v", err)
	}
	current, _ := m.Get(r.SessionID)
	if _, err := a.Claim(t.Context(), current.ControlGeneration); err != nil {
		t.Fatal(err)
	}
	current, _ = m.Get(r.SessionID)
	if err := a.Input(2, current.ControlGeneration, []byte("new")); err != nil {
		t.Fatalf("input after reclaim rejected: %v", err)
	}
	select {
	case message := <-a.messages:
		frame := message.(map[string]any)
		if frame["type"] != "input_ack" || frame["inputSeq"] != uint64(2) || frame["writtenBytes"] != 3 {
			t.Fatalf("unexpected write result: %+v", frame)
		}
	case <-time.After(time.Second):
		t.Fatal("reclaimed input did not reach the PTY")
	}
	if err := a.Input(2, current.ControlGeneration, []byte("duplicate")); errorCode(err) != "invalid_terminal_sequence" {
		t.Fatalf("duplicate input accepted: %v", err)
	}
	if err := a.Input(4, current.ControlGeneration, []byte("gap")); errorCode(err) != "invalid_terminal_sequence" {
		t.Fatalf("input gap accepted: %v", err)
	}
	if err := a.Input(3, current.ControlGeneration, []byte("next")); err != nil {
		t.Fatalf("rejected duplicate/gap changed the expected sequence: %v", err)
	}
}

type resizingVirtual struct {
	fakeVirtual
	started chan struct{}
}

func (v resizingVirtual) Resize(ctx context.Context, _ pty.Size) ([][]byte, error) {
	close(v.started)
	<-ctx.Done()
	return nil, ctx.Err()
}

func TestClosingCancelsVTReflowBeforeReleasingTheProcess(t *testing.T) {
	v := resizingVirtual{started: make(chan struct{})}
	m := newTestManager(t, &fakeBackend{})
	m.options.virtual = func(context.Context, pty.Size) (emulator, error) { return v, nil }
	r := request(m, "session", 0)
	if _, err := m.Open(r); err != nil {
		t.Fatal(err)
	}
	awaitState(t, m, r.SessionID, "running")
	c, _ := readyConnection(t, m, r, "control-if-free")
	state, _ := m.Get(r.SessionID)
	resized := make(chan error, 1)
	go func() { resized <- c.Resize(state.ControlGeneration, pty.Size{Cols: 40, Rows: 10}) }()
	select {
	case <-v.started:
	case <-time.After(time.Second):
		t.Fatal("VT resize did not start")
	}
	if _, err := m.Close(identity(m, r)); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-resized:
		if errorCode(err) != "terminal_exited" {
			t.Fatalf("wrong cancelled resize result: %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("close did not interrupt VT reflow")
	}
	state = awaitState(t, m, r.SessionID, "closed")
	if state.LastError != "" || !state.OutputTruncated || m.List().ActiveCount != 0 {
		t.Fatalf("resize cancellation left a failed process or claimed complete output: %+v", state)
	}
}
