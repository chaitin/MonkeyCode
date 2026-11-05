// [INPUT]: 依赖显式指定的新引擎、真实 stdio 适配器、本机模型替身、可停止的后台进程与会话空闲检测。
// [OUTPUT]: 验证用户停止主动唤醒空闲模型确认；运行中合入当前轮，不并发启动另一轮。
// [POS]: 用户停止语义的跨仓回归，不依赖真实模型或外部网络。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package engine

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestManualTaskStopContextWithRealEngine(t *testing.T) {
	bin := os.Getenv("MONKEYAI_TEST_TASK_STOP_ENGINE")
	if bin == "" {
		t.Skip("set MONKEYAI_TEST_TASK_STOP_ENGINE to the pinned engine binary")
	}
	if runtime.GOOS == "windows" {
		t.Skip("the cancellable process fixture requires a Unix shell")
	}
	for _, tc := range []struct {
		name    string
		active  bool
		archive bool
	}{{name: "idle"}, {name: "active", active: true}, {name: "archive", archive: true}} {
		t.Run(tc.name, func(t *testing.T) {
			active := tc.active
			ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
			defer cancel()
			ready, release := make(chan struct{}), make(chan struct{})
			requests := make(chan string, 4)
			var calls, notificationTurns atomic.Int32
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var body struct {
					Stream   bool              `json:"stream"`
					Tools    []json.RawMessage `json:"tools"`
					Messages json.RawMessage   `json:"messages"`
				}
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
					t.Error(err)
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				if !body.Stream {
					w.Header().Set("Content-Type", "application/json")
					_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"fixture"}}]}`))
					return
				}
				delta, reason := map[string]any{"role": "assistant", "content": "fixture"}, "stop"
				if len(body.Tools) > 0 {
					n := calls.Add(1)
					switch n {
					case 1:
						code := `const r = await tools.Bash({command:"printf 'test started\\n'; tail -f /dev/null",description:"manual stop test",run_in_background:true});text(r.content);`
						args, _ := json.Marshal(map[string]string{"code": code})
						delta = map[string]any{"role": "assistant", "tool_calls": []any{map[string]any{"index": 0, "id": "launch-test", "type": "function", "function": map[string]any{"name": "ExecuteCode", "arguments": string(args)}}}}
						reason = "tool_calls"
					case 2:
						close(ready)
						if active {
							select {
							case <-release:
							case <-r.Context().Done():
								return
							}
							args, _ := json.Marshal(map[string]string{"code": `text("continue unrelated work");`})
							delta = map[string]any{"role": "assistant", "tool_calls": []any{map[string]any{"index": 0, "id": "other-work", "type": "function", "function": map[string]any{"name": "ExecuteCode", "arguments": string(args)}}}}
							reason = "tool_calls"
						}
					default:
						requests <- string(body.Messages)
						if !tc.archive {
							delta = map[string]any{"role": "assistant", "content": "已停止，不会自动重启该任务。"}
						}
					}
				}
				w.Header().Set("Content-Type", "text/event-stream")
				for _, choice := range []any{map[string]any{"index": 0, "delta": delta}, map[string]any{"index": 0, "delta": map[string]any{}, "finish_reason": reason}} {
					data, _ := json.Marshal(map[string]any{"id": "stop-fixture", "object": "chat.completion.chunk", "choices": []any{choice}})
					_, _ = fmt.Fprintf(w, "data: %s\n\n", data)
				}
				_, _ = w.Write([]byte("data: [DONE]\n\n"))
			}))
			t.Cleanup(upstream.Close)
			e, err := NewOhMyAgent(Options{Bin: bin, ProfileDir: t.TempDir()})
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(e.Stop)
			stops, notices, acknowledgments := make(chan struct{}, 4), make(chan bool, 4), make(chan struct{}, 4)
			e.Handlers().TurnStarted = append(e.Handlers().TurnStarted, func(_, _ string) { notificationTurns.Add(1) })
			e.Handlers().TurnStopped = append(e.Handlers().TurnStopped, func(*TurnStopped) { stops <- struct{}{} })
			e.Handlers().Message = append(e.Handlers().Message, func(exchange Exchange) {
				if exchange.Direction != "in" {
					return
				}
				var frame struct {
					Method string `json:"method"`
					Params struct {
						Type string `json:"type"`
						Data struct {
							Status      string `json:"status"`
							UserStopped bool   `json:"user_stopped"`
						} `json:"data"`
					} `json:"params"`
				}
				if json.Unmarshal(exchange.Message, &frame) != nil || frame.Method != "event/stream" {
					return
				}
				if frame.Params.Type == "task_notification" && frame.Params.Data.Status == "stopped" {
					notices <- frame.Params.Data.UserStopped
				}
				if frame.Params.Type == "model_done" && strings.Contains(string(exchange.Message), "已停止，不会自动重启该任务。") {
					acknowledgments <- struct{}{}
				}
			})
			if _, err := e.Start(ctx); err != nil {
				t.Fatal(err)
			}
			created, err := e.CreateSession(ctx, CreateSessionParams{
				Cwd: t.TempDir(), PermissionMode: "bypassPermissions", Model: "fixture",
				ModelConfig:    &ModelConfig{Name: "fixture", Type: "openai-chat", Model: "fixture", BaseURL: upstream.URL, APIKey: "fixture", ContextWindow: 128000, MaxOutput: 1000},
				ResourceConfig: &ResourceConfig{Revision: 1, Rules: []ResourceRef{}, Skills: []ResourceRef{}, Experts: []ResourceRef{}, BuiltinTools: ToolFilter{Whitelist: []string{"Bash", "TaskOutput"}}, MCPConfig: MCPConfig{Servers: []MCPServer{}}},
			})
			if err != nil {
				t.Fatal(err)
			}
			await := func(ch <-chan struct{}) {
				t.Helper()
				select {
				case <-ch:
				case <-ctx.Done():
					t.Fatal(ctx.Err())
				}
			}
			if err := e.SendMessage(ctx, created.SessionID, "launch the background test"); err != nil {
				t.Fatal(err)
			}
			await(ready)
			if !active {
				await(stops)
			}
			current, err := e.live()
			if err != nil {
				t.Fatal(err)
			}
			raw, err := current.call(ctx, "task/list", map[string]any{"session_id": created.SessionID}, "", callOptions{timeout: quickTimeout})
			if err != nil {
				t.Fatal(err)
			}
			var listed struct {
				Tasks []struct {
					ID     string `json:"task_id"`
					Status string `json:"status"`
				} `json:"tasks"`
			}
			if err := json.Unmarshal(raw, &listed); err != nil || len(listed.Tasks) != 1 || listed.Tasks[0].Status != "running" {
				t.Fatalf("background test was not running: %s, %v", raw, err)
			}
			var stopped bool
			if tc.archive {
				stopped, err = e.CancelTaskForArchive(ctx, created.SessionID, listed.Tasks[0].ID, "")
			} else {
				stopped, err = e.CancelTask(ctx, created.SessionID, listed.Tasks[0].ID)
			}
			if err != nil || !stopped {
				t.Fatalf("stop = %v, %v", stopped, err)
			}
			if active {
				close(release)
			}
			select {
			case userStopped := <-notices:
				if userStopped == tc.archive {
					t.Fatal("client confused individual stop with archive cleanup")
				}
			case <-ctx.Done():
				t.Fatal(ctx.Err())
			}
			if tc.archive {
				// Host-only notification delivery precedes release of the transport's run ownership.
				ticker := time.NewTicker(10 * time.Millisecond)
				defer ticker.Stop()
				for {
					raw, err := current.call(ctx, "session/quiescence", map[string]any{"session_id": created.SessionID}, "", callOptions{timeout: quickTimeout})
					if err != nil {
						t.Fatal(err)
					}
					var state struct {
						Quiescent bool `json:"quiescent"`
					}
					if err := json.Unmarshal(raw, &state); err != nil {
						t.Fatal(err)
					}
					if state.Quiescent {
						break
					}
					select {
					case <-ticker.C:
					case <-ctx.Done():
						t.Fatal(ctx.Err())
					}
				}
				if err := e.SendMessage(ctx, created.SessionID, "summarize the existing results"); err != nil {
					t.Fatal(err)
				}
			}
			select {
			case prompt := <-requests:
				if tc.archive {
					if strings.Contains(prompt, "The user manually stopped this task") {
						t.Fatal("archive cleanup fabricated an individual stop request")
					}
				} else if !strings.Contains(prompt, "The user manually stopped this task") || !strings.Contains(prompt, "Do not restart, retry, or replace") || !strings.Contains(prompt, "Acknowledge the user") {
					t.Fatalf("normal model request lost user intent: %s", prompt)
				}
			case <-ctx.Done():
				t.Fatal(ctx.Err())
			}
			if !tc.archive {
				await(acknowledgments)
			}
			await(stops)
			wantTurns := int32(1)
			if active || tc.archive {
				wantTurns = 0
			}
			if notificationTurns.Load() != wantTurns || calls.Load() != 3 {
				t.Fatalf("manual stop acknowledgment turns=%d calls=%d, want turns=%d calls=3", notificationTurns.Load(), calls.Load(), wantTurns)
			}
		})
	}
}
