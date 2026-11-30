/**
 * [INPUT]: 依赖真实 JSON-RPC 连接、审批队列和可控关闭回调。
 * [OUTPUT]: 验证断线保留、唯一应答、并发补发和跨会话查询隔离。
 * [POS]: 审批和提问的断线回归；复现请求失败先于登记移除的窗口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package session

import (
	"context"
	"encoding/json"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
)

func TestApprovalLookupDoesNotBlockOtherSessionSummaries(t *testing.T) {
	registry, queue, entry, calls := approvalFixture(t)
	client, _ := testClient(t, registry, nil)
	queue.Enqueue("session", entry)
	registry.Watch("session", client)
	entered, resume := make(chan struct{}), make(chan struct{})
	unblock := sync.OnceFunc(func() { close(resume) })
	defer unblock()
	queue.deps.Targets = func(id string) []Client {
		close(entered)
		<-resume
		return registry.Controllers(id)
	}
	done := make(chan error, 1)
	go func() {
		_, err := queue.Answer(context.Background(), "session", entry.RequestID, entry.Version, uuid.NewString(), json.RawMessage(`{"outcome":{"outcome":"selected","optionId":"allow"}}`), client)
		done <- err
	}()
	select {
	case <-entered:
	case <-time.After(time.Second):
		t.Fatal("审批未进入控制端查询")
	}
	pending := make(chan string, 1)
	go func() { pending <- queue.PendingKind("healthy") }()
	select {
	case kind := <-pending:
		if kind != "" {
			t.Fatal("其他会话出现待审批状态")
		}
	case <-time.After(time.Second):
		t.Fatal("其他会话的列表摘要在等待本次审批")
	}
	unblock()
	if err := <-done; err != nil || calls.Load() != 1 {
		t.Fatalf("审批未唯一提交: calls=%d err=%v", calls.Load(), err)
	}
}

func TestConcurrentDeliveryDoesNotRepeatAnAnswerBeingAccepted(t *testing.T) {
	for _, kind := range []string{"permission", "question"} {
		t.Run(kind, func(t *testing.T) {
			registry, queue, entry, calls := approvalFixture(t)
			entry.Kind = kind
			if kind == "question" {
				entry.Method = "_monkeyai/session/question"
			}
			client, wire := testClient(t, registry, nil)
			registry.Watch("session", client)
			queue.Enqueue("session", entry)
			request := readInteraction(t, wire)

			// 较长但未超预算的答案放大解析窗口；重投可以与答案受理交错。
			response := map[string]any{"padding": strings.Repeat("x", 60_000)}
			if kind == "permission" {
				response["outcome"] = map[string]any{"outcome": "selected", "optionId": "allow"}
			} else {
				response["answers"] = []any{map[string]any{"selected": []string{"yes"}}}
			}
			result, err := json.Marshal(response)
			if err != nil {
				t.Fatal(err)
			}
			frame, err := json.Marshal(jsonrpc.Message{JSONRPC: "2.0", ID: request.ID, Result: result})
			if err != nil {
				t.Fatal(err)
			}
			stop := make(chan struct{})
			var wg sync.WaitGroup
			wg.Add(1)
			go func() {
				defer wg.Done()
				for {
					select {
					case <-stop:
						return
					default:
						queue.Deliver("session")
						runtime.Gosched()
					}
				}
			}()
			defer func() { close(stop); wg.Wait() }()
			wire.incoming <- frame
			deadline := time.NewTimer(time.Second)
			defer deadline.Stop()
			tick := time.NewTicker(time.Millisecond)
			defer tick.Stop()
			for {
				record, err := queue.deps.Journal.Get("session", entry.Version)
				if err != nil {
					t.Fatal(err)
				}
				if record != nil && record.State == "resolved" {
					break
				}
				select {
				case <-deadline.C:
					t.Fatal("answer was not resolved")
				case <-tick.C:
				}
			}
			if calls.Load() != 1 {
				t.Fatalf("answer reached the engine %d times", calls.Load())
			}
			for {
				select {
				case raw := <-wire.outgoing:
					var extra jsonrpc.Message
					if err := json.Unmarshal(raw, &extra); err != nil {
						t.Fatal(err)
					}
					if extra.Method == entry.Method {
						t.Fatal("an answer being accepted was delivered again")
					}
				default:
					return
				}
			}
		})
	}
}

func TestDisconnectedInteractionsWaitForAnAnswerAfterReconnect(t *testing.T) {
	for _, kind := range []string{"permission", "question"} {
		t.Run(kind, func(t *testing.T) {
			registry := NewRegistry(nil)
			release := make(chan struct{})
			first, before := testClient(t, registry, func() { <-release })
			registry.Watch("session", first)
			t.Cleanup(func() { close(release) })
			answers := make(chan bool, 4)
			journal := store.NewInteractions(t.TempDir())
			queue := NewApprovalQueue(ApprovalDeps{
				Targets: registry.Controllers, Alive: registry.Alive, Journal: journal,
				Exists: func(string) bool { return true }, Flush: func(string) {}, Log: func(string) {},
				RespondPermission: func(_ context.Context, _ string, approved, _ bool) error { answers <- approved; return nil },
				RespondQuestion: func(_ context.Context, _ string, result []json.RawMessage, cancelled, invalidated bool) error {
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
				waiting := pending == entry && len(entry.deliveries) == 0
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
			second, after := testClient(t, registry, nil)
			registry.Watch("session", second)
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
			// 引擎回调先返回，队列随后才提交 resolved；删除临时目录前必须等落盘收尾。
			until := time.Now().Add(time.Second)
			for {
				record, err := journal.Get("session", entry.Version)
				if err != nil {
					t.Fatal(err)
				}
				if record != nil && record.State == "resolved" {
					break
				}
				if time.Now().After(until) {
					t.Fatal("answer result was not persisted")
				}
				time.Sleep(time.Millisecond)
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
