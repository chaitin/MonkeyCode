/**
 * [INPUT]: 依赖真实会话创建与输入入口、stdio 引擎替身、HTTP 上报替身及本机会话存储。
 * [OUTPUT]: 验证旧父会话未登记时，临时任务仍能创建、执行并上传；覆盖创建后开启、冷启动和关闭策略，临时任务不冒用父专家身份。
 * [POS]: 临时会话与上报登记的接线回归；父会话只补元数据，不补历史轮次。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package session

import (
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/reporting"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func TestOneShotReportsWithUnregisteredParent(t *testing.T) {
	for _, scenario := range []string{"enabled", "enabled-before-prompt", "cold-start", "disabled"} {
		t.Run(scenario, func(t *testing.T) {
			m, _ := resourcesManager(t, &connectorSource{})
			parent := &store.SessionInfo{ID: storedSessionID, ExpertID: "monkeyai-design", Cwd: t.TempDir(), CreatedAt: "2025-01-01T00:00:00Z", Mode: "auto", Model: "fixture", Status: "idle"}
			if _, err := m.deps.Store.Create(parent); err != nil {
				t.Fatal(err)
			}
			var enabled, parentRegistered atomic.Bool
			enabled.Store(scenario == "enabled" || scenario == "cold-start")
			var acked, sessionRequests atomic.Int64
			uploaded := make(chan reporting.Turn, 4)
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch {
				case r.URL.Path == "/api/v1/settings":
					fmt.Fprintf(w, `{"settings":{"session_reporting":{"enabled":%t}}}`, enabled.Load())
				case strings.HasPrefix(r.URL.Path, "/api/v1/sessions/") && r.Method == http.MethodPut:
					sessionRequests.Add(1)
					var metadata reporting.Session
					if err := json.NewDecoder(r.Body).Decode(&metadata); err != nil {
						t.Error(err)
						w.WriteHeader(http.StatusBadRequest)
						return
					}
					if r.URL.Path == "/api/v1/sessions/"+parent.ID {
						parentRegistered.Store(true)
						fmt.Fprintf(w, `{"state_seq":%d,"acked_turn":0}`, metadata.StateSeq)
					} else {
						if !parentRegistered.Load() || metadata.ParentSessionID != parent.ID || metadata.SessionType != "tool" {
							t.Errorf("temporary session lost its parent or log ownership: %+v", metadata)
						}
						fmt.Fprintf(w, `{"state_seq":%d,"acked_turn":%d}`, metadata.StateSeq, acked.Load())
					}
				case strings.HasSuffix(r.URL.Path, "/turns"):
					sessionRequests.Add(1)
					if r.URL.Path == "/api/v1/sessions/"+parent.ID+"/turns" {
						t.Error("parent metadata registration invented a historical turn")
					}
					reader, err := gzip.NewReader(r.Body)
					if err != nil {
						t.Error(err)
						w.WriteHeader(http.StatusBadRequest)
						return
					}
					defer reader.Close()
					var batch struct {
						Turns []reporting.Turn `json:"turns"`
					}
					if err := json.NewDecoder(reader).Decode(&batch); err != nil || len(batch.Turns) != 1 {
						t.Errorf("invalid temporary report: %+v, %v", batch, err)
						w.WriteHeader(http.StatusBadRequest)
						return
					}
					acked.Store(batch.Turns[0].Index)
					uploaded <- batch.Turns[0]
					fmt.Fprintf(w, `{"acked_turn":%d}`, acked.Load())
				default:
					fmt.Fprint(w, `{}`)
				}
			}))
			t.Cleanup(server.Close)
			api := controlplane.New(server.URL, func(context.Context) (string, error) { return "test-oauth", nil })
			t.Cleanup(api.Stop)
			reporter, err := reporting.New(reporting.Options{ProfileDir: m.deps.ProfileDir, API: api, Device: reporting.Device{MachineID: "20000000-0000-4000-8000-000000000002", ClientType: "desktop"}})
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(reporter.Stop)
			m.deps.Reporting, m.oneShots.reporting = reporter, reporter
			waitPolicy := func(want bool) {
				t.Helper()
				deadline := time.Now().Add(5 * time.Second)
				for {
					status := reporter.Status()
					if status.PolicyKnown && status.Enabled == want {
						return
					}
					if time.Now().After(deadline) {
						t.Fatalf("policy did not become enabled=%t: %+v", want, status)
					}
					time.Sleep(time.Millisecond)
				}
			}
			if scenario != "cold-start" {
				reporter.Start()
				waitPolicy(enabled.Load())
			}
			client, _ := testClient(t, m.deps.Clients, nil)
			m.deps.Clients.SetCapability(client, true)
			// 协议替身确认收到输入后结束一轮，验证真实创建、发送和释放链路。
			var inputs atomic.Int64
			handlers := m.deps.Engine.Handlers()
			handlers.Message = append(handlers.Message, func(exchange engine.Exchange) {
				if exchange.Direction == "in" && exchange.RequestMethod == "session/sendMessage" {
					inputs.Add(1)
					for _, stopped := range handlers.TurnStopped {
						stopped(&engine.TurnStopped{SessionID: exchange.SessionID, StopReason: "complete"})
					}
				}
			})
			ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
			defer cancel()
			created, err := m.NewSession(ctx, parent.Cwd, map[string]any{"model": "fixture", "runOnce": true, "parentSessionId": parent.ID}, client)
			if err != nil {
				t.Fatalf("old parent prevented temporary task creation: %v", err)
			}
			id := created["sessionId"].(string)
			if !enabled.Load() && (reporter.Enrolled(parent.ID) || reporter.Enrolled(id)) {
				t.Fatal("disabled policy registered the parent or temporary session")
			}
			if scenario == "enabled-before-prompt" {
				enabled.Store(true)
				reporter.Resume()
				waitPolicy(true)
			}
			response, err := m.Prompt(ctx, id, []map[string]any{{"type": "text", "text": "分层任务输入"}}, client)
			if err != nil || response == nil || response.StopReason != "end_turn" {
				t.Fatalf("report registration blocked the temporary task: %+v, %v", response, err)
			}
			if inputs.Load() != 1 || m.oneShots.Has(id) || reporter.HasPending(parent.ID) {
				t.Fatal("temporary task did not finish once, or parent registration invented a turn")
			}
			if info, err := m.deps.Store.Get(id); err != nil || info != nil {
				t.Fatalf("temporary task leaked into normal session history: %+v, %v", info, err)
			}
			if scenario == "disabled" {
				if reporter.Enrolled(parent.ID) || reporter.Enrolled(id) || sessionRequests.Load() != 0 {
					t.Fatal("disabled policy collected or uploaded a temporary task")
				}
				return
			}
			if scenario == "cold-start" {
				reporter.Start()
			}
			select {
			case turn := <-uploaded:
				if turn.Index != 1 || turn.Input.Text != "分层任务输入" || turn.Input.Kind != "agent" || string(turn.ExpertID) != "null" {
					t.Fatalf("temporary task report changed its input: %+v", turn)
				}
			case <-ctx.Done():
				t.Fatalf("temporary task was not uploaded: %+v", reporter.Status())
			}
		})
	}
}
