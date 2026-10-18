// [INPUT]: 依赖真实队列、资源准备入口及可控引擎启动屏障。
// [OUTPUT]: 验证取消在发送前阻断输入，并保留暂停队列；旧标识不影响下一次准备。
// [POS]: 准备阶段的取消回归，不用已经执行的任务代替准备状态。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
)

func TestCancelPreparationStopsOnlyTheObservedAttempt(t *testing.T) {
	m, _ := operationCreationManager(t)
	started := make(chan context.Context, 2)
	m.deps.EnsureEngine = func(ctx context.Context) error { started <- ctx; <-ctx.Done(); return context.Cause(ctx) }
	selectionVersion := int64(2)
	if _, err := m.deps.Store.Create(&store.SessionInfo{ID: "session", Cwd: t.TempDir(), Model: "fixture", Mode: "auto", Status: "created", SkillSelectionVersion: &selectionVersion, ResourceIDs: &[]string{}}); err != nil {
		t.Fatal(err)
	}
	if _, err := m.deps.Store.SetQueue("session", store.SessionQueue{Paused: true, Messages: []store.QueuedMessage{{ID: "message", Text: "hello", Attachments: []store.QueuedAttachment{}}}}); err != nil {
		t.Fatal(err)
	}
	begin := func() (string, context.Context, <-chan error) {
		t.Helper()
		done := make(chan error, 1)
		go func() {
			_, err := m.Queue(context.Background(), QueueRequest{SessionID: "session", Action: "sendNow", ID: "message"}, nil)
			done <- err
		}()
		var ctx context.Context
		select {
		case ctx = <-started:
		case err := <-done:
			t.Fatalf("dispatch ended before preparation: %v", err)
		case <-time.After(3 * time.Second):
			t.Fatal("preparation did not start")
		}
		reply, err := m.Queue(context.Background(), QueueRequest{SessionID: "session", Action: "get"}, nil)
		if err != nil {
			t.Fatal(err)
		}
		queue := reply["queue"].(map[string]any)
		id, _ := queue["preparationId"].(string)
		if _, err := uuid.Parse(id); err != nil || queue["preparing"] != true {
			t.Fatalf("missing preparation identity: %+v", queue)
		}
		return id, ctx, done
	}
	stop := func(id string, done <-chan error) {
		t.Helper()
		result, err := m.CancelPreparation(context.Background(), "session", id)
		if err != nil || !result.Matched || !result.Stopped || result.ExecutionID != "" {
			t.Fatalf("cancel result: %+v %v", result, err)
		}
		select {
		case err := <-done:
			if err == nil {
				t.Fatal("cancelled input was sent")
			}
		case <-time.After(3 * time.Second):
			t.Fatal("preparation remained active")
		}
		queue, err := m.deps.Store.Queue("session")
		if err != nil || !queue.Paused || len(queue.Messages) != 1 || queue.DispatchingID != "" {
			t.Fatalf("queue not safely paused: %+v %v", queue, err)
		}
	}
	first, firstCtx, firstDone := begin()
	stale, err := m.CancelPreparation(context.Background(), "session", uuid.NewString())
	if err != nil || stale.Matched || firstCtx.Err() != nil {
		t.Fatalf("unrelated cancellation changed preparation: %+v %v", stale, err)
	}
	stop(first, firstDone)
	second, secondCtx, secondDone := begin()
	if first == second {
		t.Fatal("preparation identity was reused")
	}
	stale, err = m.CancelPreparation(context.Background(), "session", first)
	if err != nil || stale.Matched || secondCtx.Err() != nil {
		t.Fatalf("old cancellation changed next attempt: %+v %v", stale, err)
	}
	stop(second, secondDone)
}
