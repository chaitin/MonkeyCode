// [INPUT]: 依赖显式指定的新引擎、真实 stdio 适配器、本机模型替身与可停止的后台进程。
// [OUTPUT]: 验证用户停止不会额外启动轮次，停止意图进入运行中或下一次正常模型请求。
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
	for _, active := range []bool{false, true} {
		name := "idle"
		if active {
			name = "active"
		}
		t.Run(name, func(t *testing.T) {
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
			stops, notices := make(chan struct{}, 4), make(chan bool, 4)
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
				if json.Unmarshal(exchange.Message, &frame) == nil && frame.Method == "event/stream" && frame.Params.Type == "task_notification" && frame.Params.Data.Status == "stopped" {
					notices <- frame.Params.Data.UserStopped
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
			if stopped, err := e.CancelTask(ctx, created.SessionID, listed.Tasks[0].ID); err != nil || !stopped {
				t.Fatalf("manual stop = %v, %v", stopped, err)
			}
			if active {
				close(release)
			} else {
				select {
				case userStopped := <-notices:
					if !userStopped {
						t.Fatal("client lost user stop reason")
					}
				case <-ctx.Done():
					t.Fatal(ctx.Err())
				}
				if calls.Load() != 2 || notificationTurns.Load() != 0 {
					t.Fatal("manual stop woke the idle model")
				}
				if err := e.SendMessage(ctx, created.SessionID, "summarize the existing results"); err != nil {
					t.Fatal(err)
				}
			}
			select {
			case prompt := <-requests:
				if !strings.Contains(prompt, "The user manually stopped this task") || !strings.Contains(prompt, "Do not restart, retry, or replace") {
					t.Fatalf("normal model request lost user intent: %s", prompt)
				}
			case <-ctx.Done():
				t.Fatal(ctx.Err())
			}
			await(stops)
			if notificationTurns.Load() != 0 {
				t.Fatalf("manual stop started an autonomous turn: %d", notificationTurns.Load())
			}
		})
	}
}
