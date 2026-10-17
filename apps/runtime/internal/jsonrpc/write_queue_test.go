// [INPUT]: 依赖可控慢帧传输、连接关闭和共享写预算。
// [OUTPUT]: 验证顺序、数据副本、在途预算、超限及超时后的完整回收。
// [POS]: 远程出站队列回归；通过阻塞真实 Write 模拟不读取的观察端。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package jsonrpc

import (
	"context"
	"errors"
	"io"
	"sync"
	"testing"
	"time"
)

type slowFrames struct {
	gate    chan struct{}
	started chan struct{}
	written chan string
	closed  chan struct{}
	once    sync.Once
}

func newSlowFrames() *slowFrames {
	return &slowFrames{gate: make(chan struct{}), started: make(chan struct{}, 4), written: make(chan string, 4), closed: make(chan struct{})}
}
func (s *slowFrames) Read(ctx context.Context) ([]byte, error) {
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-s.closed:
		return nil, io.EOF
	}
}
func (s *slowFrames) Write(ctx context.Context, data []byte) error {
	s.started <- struct{}{}
	select {
	case <-s.gate:
		s.written <- string(data)
		return nil
	case <-ctx.Done():
		return ctx.Err()
	case <-s.closed:
		return io.ErrClosedPipe
	}
}
func (s *slowFrames) Close() error { s.once.Do(func() { close(s.closed) }); return nil }
func waitBudget(t *testing.T, budget *WriteBudget, expected int) {
	t.Helper()
	deadline := time.Now().Add(time.Second)
	for {
		budget.mu.Lock()
		actual := budget.used
		budget.mu.Unlock()
		if actual == expected {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("budget=%d, want %d", actual, expected)
		}
		time.Sleep(time.Millisecond)
	}
}

func TestQueuedWritesPreserveOrderAndOwnTheirBytes(t *testing.T) {
	base := newSlowFrames()
	budget := NewWriteBudget(100)
	queue := QueueWrites(context.Background(), base, WriteQueueOptions{MaxBytes: 100, MaxMessages: 4, MaxDelay: time.Second, Budget: budget})
	defer queue.Close()
	if err := queue.Write(context.Background(), []byte("first")); err != nil {
		t.Fatal(err)
	}
	<-base.started
	second := []byte("second")
	if err := queue.Write(context.Background(), second); err != nil {
		t.Fatal(err)
	}
	second[0] = 'X'
	waitBudget(t, budget, 11)
	close(base.gate)
	for _, expected := range []string{"first", "second"} {
		select {
		case actual := <-base.written:
			if actual != expected {
				t.Fatalf("order/data changed: %q", actual)
			}
		case <-time.After(time.Second):
			t.Fatal("write missing")
		}
	}
	waitBudget(t, budget, 0)
}

func TestQueuedWriteBudgetIncludesTheBlockedFrame(t *testing.T) {
	base := newSlowFrames()
	budget := NewWriteBudget(5)
	queue := QueueWrites(context.Background(), base, WriteQueueOptions{MaxBytes: 100, MaxMessages: 10, MaxDelay: time.Second, Budget: budget})
	if err := queue.Write(context.Background(), []byte("first")); err != nil {
		t.Fatal(err)
	}
	<-base.started
	if err := queue.Write(context.Background(), []byte("x")); !errors.Is(err, ErrWriteQueueFull) {
		t.Fatalf("unbounded write: %v", err)
	}
	select {
	case <-base.closed:
	case <-time.After(time.Second):
		t.Fatal("slow connection not closed")
	}
	waitBudget(t, budget, 0)
}

func TestQueuedWriteTimeoutAndCloseReleasePendingRequests(t *testing.T) {
	base := newSlowFrames()
	budget := NewWriteBudget(1024)
	queue := QueueWrites(context.Background(), base, WriteQueueOptions{MaxBytes: 1024, MaxMessages: 4, MaxDelay: 30 * time.Millisecond, Budget: budget})
	conn := Serve(context.Background(), queue, NewRouter(), nil)
	defer conn.Close()
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if _, err := conn.Request(ctx, "approval", map[string]any{}); err == nil || errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("pending request did not see connection close: %v", err)
	}
	waitBudget(t, budget, 0)
	<-conn.Closed()
	for i := 0; i < 10; i++ {
		if _, err := conn.Request(ctx, "later", nil); err == nil {
			t.Fatal("closed connection accepted a request")
		}
	}
	conn.pendingMu.Lock()
	pending := len(conn.pending)
	conn.pendingMu.Unlock()
	if pending != 0 {
		t.Fatalf("closed requests leaked waiters: %d", pending)
	}
}
