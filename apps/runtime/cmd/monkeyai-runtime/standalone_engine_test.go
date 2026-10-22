// [INPUT]: 依赖现有目录/网关协议、可选真实引擎与远程 ACP 连接。
// [OUTPUT]: 提供模型 HTTP 替身并验证独立进程通过专用授权创建、发送和保存会话。
// [POS]: standalone 测试的执行验证；只有显式指定真实引擎才执行模型轮次。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"
)

const standaloneReply = "standalone-engine-completed"

// 只模拟既有控制面目录与模型 HTTP 应答；Agent 进程、会话和消息投影使用产品代码。
func (f *standaloneFixture) executionHTTP(w http.ResponseWriter, r *http.Request) bool {
	path := r.URL.Path
	if path == "/model/v1/chat/completions" {
		if r.Header.Get("Authorization") != "Bearer fixture-gateway" {
			w.WriteHeader(http.StatusUnauthorized)
			return true
		}
		var input struct {
			Stream bool `json:"stream"`
		}
		if json.NewDecoder(r.Body).Decode(&input) != nil {
			w.WriteHeader(http.StatusBadRequest)
			return true
		}
		if !input.Stream {
			_ = json.NewEncoder(w).Encode(map[string]any{"id": "title", "choices": []any{map[string]any{
				"message": map[string]string{"role": "assistant", "content": "Standalone test"}, "finish_reason": "stop"}}})
			return true
		}
		w.Header().Set("Content-Type", "text/event-stream")
		for index, delta := range []any{map[string]string{"role": "assistant", "content": standaloneReply}, map[string]any{}} {
			var finish any
			if index == 1 {
				finish = "stop"
			}
			body, _ := json.Marshal(map[string]any{"id": "standalone-test", "object": "chat.completion.chunk",
				"choices": []any{map[string]any{"index": 0, "delta": delta, "finish_reason": finish}},
				"usage":   map[string]int{"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}})
			fmt.Fprintf(w, "data: %s\n\n", body)
		}
		fmt.Fprint(w, "data: [DONE]\n\n")
		return true
	}
	var result any
	switch path {
	case "/api/v1/models":
		result = map[string]any{"version": "v1",
			"model_gateway": map[string]string{"base_url": "http://" + r.Host + "/model/v1", "authentication": "api_key"},
			"models": []any{map[string]any{"id": "standalone-model", "model": "fixture-model", "display_name": "Fixture",
				"protocol": "openai_chat_completions", "ownership_type": "system", "context_window_tokens": 32000,
				"max_output_tokens": 1024, "supports_vision": false, "credit_multiplier": 1}}}
	case "/api/v1/api-keys":
		result = map[string]any{"id": "fixture-key", "api_key": "fixture-gateway", "key_prefix": "fixture",
			"scopes": []string{"model:invoke", "mcp:invoke"}, "expires_at": nil}
	case "/api/v1/api-keys/fixture-key":
		w.WriteHeader(http.StatusNoContent)
		return true
	case "/api/v1/resources/resolve":
		result = map[string]any{"available": true, "rules": []any{}, "skills": []any{}, "connectors": []any{}, "issues": []any{}}
	case "/api/v1/rules", "/api/v1/skills", "/api/v1/experts", "/api/v1/connectors":
		result = map[string]any{"version": "v1", strings.TrimPrefix(path, "/api/v1/"): []any{}}
	default:
		return false
	}
	if r.Header.Get("Authorization") != "Bearer "+f.publisher {
		w.WriteHeader(http.StatusUnauthorized)
		return true
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(result)
	return true
}

func standaloneRPC(t *testing.T, ws *websocket.Conn, method string, params any) json.RawMessage {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	id := uuid.NewString()
	body, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": id, "method": method, "params": params})
	if err := ws.Write(ctx, websocket.MessageText, body); err != nil {
		t.Fatal(err)
	}
	for {
		_, data, err := ws.Read(ctx)
		if err != nil {
			t.Fatal(err)
		}
		var reply struct {
			ID     string          `json:"id"`
			Result json.RawMessage `json:"result"`
			Error  json.RawMessage `json:"error"`
		}
		if json.Unmarshal(data, &reply) != nil {
			t.Fatal("invalid ACP reply")
		}
		if reply.ID != id {
			continue
		}
		if reply.Error != nil {
			t.Fatalf("%s: %s", method, reply.Error)
		}
		return reply.Result
	}
}

func executeStandaloneTurn(t *testing.T, ws *websocket.Conn) string {
	t.Helper()
	created := standaloneRPC(t, ws, "session/new", map[string]any{"cwd": "", "mcpServers": []any{},
		"_meta": map[string]any{"operationId": uuid.NewString(), "model": "standalone-model"}})
	var result struct {
		SessionID string `json:"sessionId"`
	}
	if json.Unmarshal(created, &result) != nil || result.SessionID == "" {
		t.Fatalf("creation result: %s", created)
	}
	standaloneRPC(t, ws, "_monkeyai/session/queue", map[string]any{"sessionId": result.SessionID, "action": "add",
		"id": uuid.NewString(), "text": "reply once", "sendIfIdle": true, "_meta": map[string]any{"operationId": uuid.NewString()}})
	timer := time.NewTimer(20 * time.Second)
	defer timer.Stop()
	ticker := time.NewTicker(50 * time.Millisecond)
	defer ticker.Stop()
	for {
		messages := standaloneRPC(t, ws, "_monkeyai/session/messages", map[string]any{"sessionId": result.SessionID})
		if bytes.Contains(messages, []byte(standaloneReply)) {
			standaloneRPC(t, ws, "session/close", map[string]any{"sessionId": result.SessionID})
			return result.SessionID
		}
		select {
		case <-timer.C:
			t.Fatalf("engine response missing from stored messages: %s", messages)
		case <-ticker.C:
		}
	}
}
