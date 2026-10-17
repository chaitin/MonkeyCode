// [INPUT]: 依赖真实操作服务、临时目录和可控落盘失败。
// [OUTPUT]: 验证并发去重、断线独立执行、崩溃恢复、参数冲突与数据隔离。
// [POS]: 持久受理的故障边界测试；所有副作用均由可观察回调模拟。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package operation

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
)

func fixture(t *testing.T) (*Service, Request) {
	t.Helper()
	target := device.Identity{ServerID: uuid.NewString(), UserID: uuid.NewString(), MachineID: uuid.NewString()}
	digest, err := Digest(map[string]any{"cwd": "/workspace", "_meta": map[string]any{"model": "fixture"}})
	if err != nil {
		t.Fatal(err)
	}
	s := New(t.TempDir(), target.UserID)
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		s.Close(ctx)
	})
	return s, Request{OperationID: uuid.NewString(), Method: "session/new", Target: target, Digest: digest}
}

func readState(t *testing.T, s *Service, request Request, expected State) *Record {
	t.Helper()
	record, err := s.Get(request.Target, request.OperationID)
	if err != nil || record.State != expected {
		t.Fatalf("state: %v, error: %v, want %v", record, err, expected)
	}
	return record
}

func TestAcceptedOperationOutlivesItsConnectionAndConcurrentRetries(t *testing.T) {
	s, request := fixture(t)
	waiter, cancel := context.WithCancel(context.Background())
	started, finish := make(chan struct{}), make(chan struct{})
	var calls atomic.Int64
	run := func(ctx context.Context, attempt *Attempt) (any, error) {
		calls.Add(1)
		if err := attempt.BindSession("saved-session"); err != nil {
			return nil, err
		}
		close(started)
		select {
		case <-finish:
			return map[string]any{"sessionId": "saved-session"}, nil
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	first := make(chan error, 1)
	go func() { _, err := s.Execute(waiter, request, run); first <- err }()
	<-started
	if readState(t, s, request, Running).SessionID != "saved-session" {
		t.Fatal("missing durable session mapping")
	}
	// 直接读落盘记录，确认副作用开始前已保存 ID。
	record, err := s.read(request.OperationID)
	if err != nil || record.SessionID != "saved-session" {
		t.Fatalf("mapping not on disk: %v %v", record, err)
	}
	cancel()
	if err := <-first; !errors.Is(err, context.Canceled) {
		t.Fatalf("caller: %v", err)
	}
	var wg sync.WaitGroup
	for range 24 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			response, err := s.Execute(context.Background(), request, run)
			if err != nil || string(response) != `{"sessionId":"saved-session"}` {
				t.Errorf("retry: %s %v", response, err)
			}
		}()
	}
	close(finish)
	wg.Wait()
	if calls.Load() != 1 {
		t.Fatalf("ran %d times", calls.Load())
	}
	readState(t, s, request, Completed)
	// 新进程的服务对象从磁盘返回原结果，无须原来的观察者或内存缓存。
	restarted := New(s.root+"/unused", request.Target.UserID)
	restarted.root = s.root
	defer restarted.cancel()
	response, err := restarted.Execute(context.Background(), request, run)
	if err != nil || string(response) != `{"sessionId":"saved-session"}` || calls.Load() != 1 {
		t.Fatalf("restart: %s %v", response, err)
	}
}

func TestRequestConflictsAndFailedResultsAreStable(t *testing.T) {
	s, request := fixture(t)
	var calls int
	run := func(context.Context, *Attempt) (any, error) {
		calls++
		return nil, jsonrpc.InvalidParams("invalid_cwd")
	}
	_, first := s.Execute(context.Background(), request, run)
	_, second := s.Execute(context.Background(), request, run)
	if first == nil || second == nil || first.Error() != second.Error() || calls != 1 {
		t.Fatalf("failed attempt replayed: %d %v %v", calls, first, second)
	}
	readState(t, s, request, Failed)
	for _, change := range []func(*Request){
		func(r *Request) { r.Method = "session/delete" },
		func(r *Request) { r.Digest = strings.Repeat("f", 64) },
		func(r *Request) { r.Target.MachineID = uuid.NewString() },
		func(r *Request) { r.Target.ServerID = uuid.NewString() },
	} {
		conflict := request
		change(&conflict)
		_, err := s.Execute(context.Background(), conflict, run)
		if err == nil || jsonrpc.AsError(err).Data.(map[string]any)["reason"] != "idempotency_conflict" {
			t.Fatalf("conflict accepted: %v", err)
		}
	}
	request.OperationID = uuid.NewString()
	_, _ = s.Execute(context.Background(), request, run)
	if calls != 2 {
		t.Fatal("new user attempt did not run")
	}
}

func TestUnfinishedRecordsAfterRestartNeverReplay(t *testing.T) {
	for _, state := range []State{Accepted, Running} {
		t.Run(string(state), func(t *testing.T) {
			s, request := fixture(t)
			now := time.Now().UTC().Format(time.RFC3339Nano)
			record := Record{Version: 1, Request: request, State: state, AcceptedAt: now, UpdatedAt: now, SessionID: "prepared-session"}
			if err := s.write(&record); err != nil {
				t.Fatal(err)
			}
			got := readState(t, s, request, Unknown)
			if got.SessionID != record.SessionID {
				t.Fatal("recovery lost the session mapping")
			}
			_, err := s.Execute(context.Background(), request, func(context.Context, *Attempt) (any, error) {
				t.Error("replayed unfinished operation")
				return nil, nil
			})
			if err == nil || jsonrpc.AsError(err).Data.(map[string]any)["reason"] != "outcome_unknown" {
				t.Fatalf("unknown: %v", err)
			}
		})
	}
}

func TestWriteFailuresCannotAcknowledgeOrRepeatEffects(t *testing.T) {
	for _, point := range []string{"accept", "mapping", "complete"} {
		t.Run(point, func(t *testing.T) {
			s, request := fixture(t)
			s.writeFile = func(path string, data []byte) error {
				var record Record
				if err := json.Unmarshal(data, &record); err != nil {
					return err
				}
				if point == "accept" && record.State == Accepted || point == "mapping" && record.SessionID != "" || point == "complete" && record.State == Completed {
					return errors.New("disk is full")
				}
				return store.WriteDurable(path, data)
			}
			var effects int
			run := func(_ context.Context, attempt *Attempt) (any, error) {
				if err := attempt.BindSession("saved-session"); err != nil {
					return nil, err
				}
				effects++
				return map[string]any{"sessionId": "saved-session"}, nil
			}
			if _, err := s.Execute(context.Background(), request, run); err == nil {
				t.Fatal("failed persistence returned success")
			}
			if point == "complete" {
				readState(t, s, request, Unknown)
				_, _ = s.Execute(context.Background(), request, run)
				if effects != 1 {
					t.Fatalf("effect repeated %d times", effects)
				}
			} else if effects != 0 {
				t.Fatal("effect ran without durable acceptance and mapping")
			}
		})
	}
}

func TestTargetIsolationMalformedRecordsAndCancellationBeforeAcceptance(t *testing.T) {
	s, request := fixture(t)
	cancelled, cancel := context.WithCancel(context.Background())
	cancel()
	run := func(context.Context, *Attempt) (any, error) { return map[string]any{"ok": true}, nil }
	if _, err := s.Execute(cancelled, request, run); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	if _, err := os.Stat(s.path(request.OperationID)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("cancelled request persisted: %v", err)
	}
	if _, err := s.Execute(context.Background(), request, run); err != nil {
		t.Fatal(err)
	}
	for _, other := range []device.Identity{
		{ServerID: request.Target.ServerID, UserID: uuid.NewString(), MachineID: request.Target.MachineID},
		{ServerID: uuid.NewString(), UserID: request.Target.UserID, MachineID: request.Target.MachineID},
	} {
		if _, err := s.Get(other, request.OperationID); err == nil {
			t.Fatal("result crossed identity")
		}
	}
	if _, err := s.Get(request.Target, "../other"); err == nil {
		t.Fatal("invalid path accepted")
	}
	if err := os.WriteFile(s.path(request.OperationID), []byte("broken"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Execute(context.Background(), request, run); err == nil {
		t.Fatal("corrupt record overwritten")
	}
	data, _ := os.ReadFile(s.path(request.OperationID))
	if string(data) != "broken" {
		t.Fatal("damaged record lost")
	}
}

func TestRuntimeShutdownEndsItsTasksAndRetainsUnknownResult(t *testing.T) {
	s, request := fixture(t)
	started, stopped := make(chan struct{}), make(chan error, 1)
	go func() {
		_, err := s.Execute(context.Background(), request, func(ctx context.Context, _ *Attempt) (any, error) {
			close(started)
			<-ctx.Done()
			return nil, ctx.Err()
		})
		stopped <- err
	}()
	<-started
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	s.Close(ctx)
	if err := <-stopped; err == nil {
		t.Fatal("cancelled task acknowledged success")
	}
	readState(t, s, request, Unknown)
}

func TestDigestIgnoresObjectOrderingButPreservesArrays(t *testing.T) {
	var first, second, changed any
	_ = json.Unmarshal([]byte(`{"b":1,"a":[1,2]}`), &first)
	_ = json.Unmarshal([]byte(`{"a":[1,2],"b":1.0}`), &second)
	_ = json.Unmarshal([]byte(`{"a":[2,1],"b":1}`), &changed)
	a, _ := Digest(first)
	b, _ := Digest(second)
	c, _ := Digest(changed)
	if a != b || a == c {
		t.Fatal("parameter normalization changed operation identity")
	}
}
