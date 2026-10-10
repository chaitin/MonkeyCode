/**
 * [INPUT]: 依赖真实 JSON-RPC 连接、审批队列和可控关闭回调。
 * [OUTPUT]: 验证断线期间交互仍保留，重连后只有实际答案到达引擎。
 * [POS]: 审批和提问的断线回归；复现请求失败先于登记移除的窗口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package session

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
)

func TestDisconnectedInteractionsWaitForAnAnswerAfterReconnect(t *testing.T) {
	for _, kind := range []string{"permission", "question"} {
		t.Run(kind, func(t *testing.T) {
			registry := NewRegistry(nil)
			release := make(chan struct{})
			first, before := testClient(t, registry, func() { <-release })
			t.Cleanup(func() { close(release) })
			answers := make(chan bool, 4)
			queue := NewApprovalQueue(ApprovalDeps{
				Pick: registry.Pick, Alive: registry.Alive,
				Exists: func(string) bool { return true }, Flush: func(string) {}, Log: func(string) {},
				RespondPermission: func(_ context.Context, _ string, approved, _ bool) error { answers <- approved; return nil },
				RespondQuestion: func(_ context.Context, _ string, result []json.RawMessage, cancelled bool) error {
					answers <- !cancelled && len(result) > 0
					return nil
				},
			})
			entry := &Interaction{Kind: kind, RequestID: "request", Method: "interaction", Params: map[string]any{}}
			queue.Enqueue("session", entry)
			select {
			case <-before.outgoing:
			case <-time.After(time.Second):
				t.Fatal("interaction was not sent to the original client")
			}
			first.Close()
			// 等旧请求完成失败分支；登记移除仍被 release 阻塞。
			deadline := time.NewTimer(time.Second)
			defer deadline.Stop()
			tick := time.NewTicker(time.Millisecond)
			defer tick.Stop()
			for {
				queue.mu.Lock()
				pending := queue.pending["session"]["request"]
				waiting := pending == entry && entry.target == nil
				queue.mu.Unlock()
				if pending == nil {
					t.Fatal("disconnect removed an unanswered interaction")
				}
				if waiting {
					break
				}
				select {
				case <-tick.C:
				case <-deadline.C:
					t.Fatal("interaction did not return to the waiting state")
				}
			}
			select {
			case answer := <-answers:
				t.Fatalf("disconnect answered the interaction: %v", answer)
			default:
			}
			_, after := testClient(t, registry, nil)
			queue.Deliver("session")
			var request jsonrpc.Message
			select {
			case frame := <-after.outgoing:
				if err := json.Unmarshal(frame, &request); err != nil {
					t.Fatal(err)
				}
			case <-time.After(time.Second):
				t.Fatal("interaction was not redelivered")
			}
			result := json.RawMessage(`{"outcome":{"outcome":"selected","optionId":"allow"}}`)
			if kind == "question" {
				result = json.RawMessage(`{"answers":[{"selected":["yes"]}]}`)
			}
			frame, err := json.Marshal(jsonrpc.Message{JSONRPC: "2.0", ID: request.ID, Result: result})
			if err != nil {
				t.Fatal(err)
			}
			after.incoming <- frame
			select {
			case accepted := <-answers:
				if !accepted {
					t.Fatal("the real answer was declined")
				}
			case <-time.After(time.Second):
				t.Fatal("the real answer did not reach the engine")
			}
			queue.Deliver("session")
			select {
			case <-after.outgoing:
				t.Fatal("an answered interaction was delivered twice")
			default:
			}
		})
	}
}
