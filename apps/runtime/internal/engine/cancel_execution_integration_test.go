// [INPUT]: 依赖显式指定的 cancelExecution 引擎、实际 stdio 适配器与模型和 MCP HTTP 替身。
// [OUTPUT]: 验证两轮执行标识隔离，取消当前模型或工具请求，旧标识不能终止下一轮。
// [POS]: 新引擎契约的跨仓集成回归；未指定二进制时不冒充已经验证。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package engine

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"time"
)

func TestConditionalCancelWithRealEngine(t *testing.T) {
	for _, tool := range []bool{false, true} {
		name := "model"
		if tool {
			name = "mcp_tool"
		}
		t.Run(name, func(t *testing.T) { conditionalCancelWithRealEngine(t, tool) })
	}
}

func conditionalCancelWithRealEngine(t *testing.T, tool bool) {
	t.Helper()
	bin := os.Getenv("MONKEYAI_TEST_CANCEL_ENGINE")
	if bin == "" {
		t.Skip("set MONKEYAI_TEST_CANCEL_ENGINE to the engine implementing cancelExecution")
	}
	started, cancelled := make(chan struct{}, 4), make(chan struct{}, 4)
	servers := []MCPServer{}
	var preload []string
	if tool {
		peer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var request struct {
				ID     json.RawMessage `json:"id"`
				Method string          `json:"method"`
			}
			if json.NewDecoder(r.Body).Decode(&request) != nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			var result any
			switch request.Method {
			case "initialize":
				result = map[string]any{"protocolVersion": "2025-03-26", "capabilities": map[string]any{"tools": map[string]any{}}, "serverInfo": map[string]any{"name": "cancel-fixture", "version": "1"}}
			case "notifications/initialized":
				w.WriteHeader(http.StatusAccepted)
				return
			case "tools/list":
				result = map[string]any{"tools": []any{map[string]any{"name": "wait", "description": "Wait for cancellation", "inputSchema": map[string]any{"type": "object", "properties": map[string]any{}}}}}
			case "tools/call":
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusOK)
				w.(http.Flusher).Flush()
				started <- struct{}{}
				<-r.Context().Done()
				cancelled <- struct{}{}
				return
			default:
				t.Errorf("unexpected MCP method: %s", request.Method)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": request.ID, "result": result})
		}))
		t.Cleanup(peer.Close)
		servers = append(servers, MCPServer{Name: "cancel_fixture", Transport: "streamable-http", URL: peer.URL, ToolStates: map[string]bool{"wait": true}})
		preload = []string{"mcp__cancel_fixture__wait"}
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Stream bool              `json:"stream"`
			Tools  []json.RawMessage `json:"tools"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		if !body.Stream {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"test"}}]}`))
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		// 标题等辅助流式请求不属于被取消轮次；不能拿它们的 context 验证停止。
		if tool || len(body.Tools) == 0 {
			delta, reason := map[string]any{"role": "assistant", "content": "test"}, "stop"
			if tool && len(body.Tools) != 0 {
				delta = map[string]any{"role": "assistant", "tool_calls": []any{map[string]any{"index": 0, "id": "provider-call", "type": "function", "function": map[string]any{"name": "mcp__cancel_fixture__wait", "arguments": "{}"}}}}
				reason = "tool_calls"
			}
			for _, choice := range []any{map[string]any{"index": 0, "delta": delta}, map[string]any{"index": 0, "delta": map[string]any{}, "finish_reason": reason}} {
				data, _ := json.Marshal(map[string]any{"id": "cancel-fixture", "object": "chat.completion.chunk", "choices": []any{choice}})
				_, _ = fmt.Fprintf(w, "data: %s\n\n", data)
			}
			_, _ = w.Write([]byte("data: [DONE]\n\n"))
			return
		}
		_, _ = w.Write([]byte(": ready\n\n"))
		w.(http.Flusher).Flush()
		started <- struct{}{}
		<-r.Context().Done()
		cancelled <- struct{}{}
	}))
	t.Cleanup(server.Close)
	e, err := NewOhMyAgent(Options{Bin: bin, ProfileDir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(e.Stop)
	ids, stops := make(chan string, 4), make(chan struct{}, 4)
	e.Handlers().Message = append(e.Handlers().Message, func(exchange Exchange) {
		if exchange.Direction != "in" || exchange.RequestMethod != "session/sendMessage" {
			return
		}
		var frame struct {
			Result struct {
				ExecutionID string `json:"execution_id"`
			} `json:"result"`
		}
		if json.Unmarshal(exchange.Message, &frame) == nil {
			ids <- frame.Result.ExecutionID
		}
	})
	e.Handlers().TurnStopped = append(e.Handlers().TurnStopped, func(*TurnStopped) { stops <- struct{}{} })
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	info, err := e.Start(ctx)
	if err != nil || !info.Has("cancelExecution") {
		t.Fatalf("engine capability: %+v %v", info, err)
	}
	created, err := e.CreateSession(ctx, CreateSessionParams{Cwd: t.TempDir(), PermissionMode: "bypassPermissions", Model: "test", PreloadTools: preload, ModelConfig: &ModelConfig{Name: "test", Type: "openai-chat", Model: "test", BaseURL: server.URL, APIKey: "fixture", ContextWindow: 128000, MaxOutput: 1000}, ResourceConfig: &ResourceConfig{Revision: 1, Rules: []ResourceRef{}, Skills: []ResourceRef{}, Experts: []ResourceRef{}, BuiltinTools: ToolFilter{}, MCPConfig: MCPConfig{Servers: servers}}})
	if err != nil {
		t.Fatal(err)
	}
	var previous string
	for round := 0; round < 2; round++ {
		if err := e.SendMessage(ctx, created.SessionID, "wait for cancellation"); err != nil {
			t.Fatal(err)
		}
		var id string
		select {
		case id = <-ids:
		case <-ctx.Done():
			t.Fatalf("round %d waiting for execution identity: %v", round, ctx.Err())
		}
		if id == "" || id == previous {
			t.Fatalf("execution ID: %q", id)
		}
		select {
		case <-started:
		case <-ctx.Done():
			t.Fatalf("round %d waiting for model/tool request: %v", round, ctx.Err())
		}
		if previous != "" {
			result, err := e.CancelExecution(ctx, created.SessionID, previous)
			if err != nil || result.Matched {
				t.Fatalf("old execution matched: %+v %v", result, err)
			}
			select {
			case <-cancelled:
				t.Fatal("new request was cancelled by old execution ID")
			default:
			}
		}
		result, err := e.CancelExecution(ctx, created.SessionID, id)
		if err != nil || !result.Matched || !result.Stopped {
			t.Fatalf("current cancellation: %+v %v", result, err)
		}
		select {
		case <-cancelled:
		case <-ctx.Done():
			t.Fatalf("round %d waiting for downstream cancellation: %v", round, ctx.Err())
		}
		select {
		case <-stops:
		case <-ctx.Done():
			t.Fatalf("round %d waiting for turn/stopped: %v", round, ctx.Err())
		}
		previous = id
	}
}
