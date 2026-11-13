// [INPUT]: 依赖真实 HTTP 网关与隔离的服务端 MCP 夹具。
// [OUTPUT]: 验证范围注入、文档无需探测即可单次转发、凭据撤销与工具过滤。
// [POS]: 会话知识库调用边界回归；不使用真实账号与文档。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package knowledge

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
)

const kbA = "10000000-0000-4000-8000-000000000001"
const kbB = "10000000-0000-4000-8000-000000000002"
const kbC = "10000000-0000-4000-8000-000000000003"

// 与服务端工具契约对齐；包含未来工具以验证网关只开放已知操作。
const fixtureCatalog = `{"tools":[
  {"name":"kb_list","inputSchema":{"type":"object","properties":{}}},
  {"name":"kb_search","inputSchema":{"type":"object","properties":{"query":{"type":"string"},"kb_ids":{"type":"array","items":{"type":"string"}}},"required":["query"]}},
  {"name":"kb_list_documents","inputSchema":{"type":"object","properties":{"kb_id":{"type":"string"}},"required":["kb_id"]}},
  {"name":"kb_get_document","inputSchema":{"type":"object","properties":{"kb_id":{"type":"string"},"document_id":{"type":"string"},"include_content":{"type":"boolean"}},"required":["kb_id","document_id"]}},
  {"name":"kb_create_document","inputSchema":{"type":"object","properties":{"kb_id":{"type":"string"},"title":{"type":"string"},"content":{"type":"string"}},"required":["kb_id","title","content"]}},
  {"name":"kb_update_document","inputSchema":{"type":"object","properties":{"kb_id":{"type":"string"},"document_id":{"type":"string"},"title":{"type":"string"},"content":{"type":"string"}},"required":["kb_id","document_id"]}},
  {"name":"kb_delete_document","inputSchema":{"type":"object","properties":{"kb_id":{"type":"string"},"document_id":{"type":"string"}},"required":["kb_id","document_id"]}},
  {"name":"future_unscoped_tool","inputSchema":{"type":"object","properties":{}}}
]}`

func gatewayRPC(t *testing.T, target engine.MCPServer, method string, params any) (int, map[string]any) {
	t.Helper()
	body, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 7, "method": method, "params": params})
	req, _ := http.NewRequestWithContext(t.Context(), http.MethodPost, target.URL, strings.NewReader(string(body)))
	req.Header.Set("Authorization", target.Headers["Authorization"])
	response, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, response.Body)
		return response.StatusCode, nil
	}
	var result map[string]any
	if err := json.NewDecoder(response.Body).Decode(&result); err != nil {
		t.Fatal(err)
	}
	return response.StatusCode, result
}

func TestGatewayScopesEveryKnowledgeTool(t *testing.T) {
	var calls []map[string]any
	var mu sync.Mutex
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer account-secret" {
			t.Error("scope token leaked upstream")
		}
		var input struct {
			Method string         `json:"method"`
			Params map[string]any `json:"params"`
		}
		if json.NewDecoder(r.Body).Decode(&input) != nil {
			t.Error("invalid upstream JSON")
		}
		var result map[string]any
		switch input.Method {
		case "tools/list":
			if err := json.Unmarshal([]byte(fixtureCatalog), &result); err != nil {
				t.Error(err)
			}
		case "tools/call":
			mu.Lock()
			calls = append(calls, input.Params)
			mu.Unlock()
			args := input.Params["arguments"].(map[string]any)
			switch input.Params["name"] {
			case "kb_get_document", "kb_update_document", "kb_delete_document":
				kb := kbA
				if args["document_id"] == "outside" {
					kb = kbC
				}
				if args["kb_id"] != kb {
					result = map[string]any{"isError": true, "content": []any{map[string]any{"type": "text", "text": "kb_not_found"}}}
					break
				}
				data := map[string]any{"id": args["document_id"], "kb_id": kb}
				if args["document_id"] == "mismatched-kb" {
					data["kb_id"] = kbB
				} else if args["document_id"] == "mismatched-document" {
					data["id"] = "another-document"
				}
				if args["include_content"] == true {
					data["content"] = "private document"
				}
				result = toolResult(data)
			default:
				result = toolResult(args)
			}
		default:
			result = map[string]any{"serverInfo": map[string]any{"name": "server-kb"}}
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": 1, "result": result})
	}))
	defer upstream.Close()
	gateway := New(func(_ context.Context, id string) (map[string]any, error) {
		return map[string]any{"id": id, "name": "Knowledge " + id, "enabled": true, "ownership_type": "system"}, nil
	}, "me")
	local := httptest.NewServer(gateway)
	defer local.Close()
	gateway.Attach(local.URL)
	server := engine.MCPServer{URL: upstream.URL, Headers: map[string]string{"Authorization": "Bearer account-secret"}}
	bound := gateway.Bind("session", server, []string{kbB, kbA})
	if same := gateway.Bind("session", server, []string{kbA, kbB}); same.Headers["Authorization"] != bound.Headers["Authorization"] {
		t.Fatal("unchanged scope reconnected")
	}
	rpc := func(target engine.MCPServer, method string, params any) (int, map[string]any) {
		t.Helper()
		return gatewayRPC(t, target, method, params)
	}
	call := func(name string, args map[string]any) map[string]any {
		_, result := rpc(bound, "tools/call", map[string]any{"name": name, "arguments": args})
		return result
	}
	_, initialized := rpc(bound, "initialize", map[string]any{"protocolVersion": "2025-11-25"})
	if initialized["error"] != nil {
		t.Fatal(initialized)
	}
	_, directory := rpc(bound, "tools/list", map[string]any{})
	tools := directory["result"].(map[string]any)["tools"].([]any)
	if len(tools) != 7 {
		t.Fatal("unscoped tool leaked", tools)
	}
	for _, value := range tools {
		tool := value.(map[string]any)
		schema := tool["inputSchema"].(map[string]any)
		properties := schema["properties"].(map[string]any)
		if property, ok := properties["kb_id"].(map[string]any); ok {
			if !reflect.DeepEqual(property["enum"], []any{kbA, kbB}) {
				t.Fatal("tool scope not narrowed", tool)
			}
		}
		if property, ok := properties["kb_ids"].(map[string]any); ok {
			if !reflect.DeepEqual(property["items"].(map[string]any)["enum"], []any{kbA, kbB}) {
				t.Fatal("search scope not narrowed", tool)
			}
		}
		switch tool["name"] {
		case "kb_get_document", "kb_update_document", "kb_delete_document":
			if !reflect.DeepEqual(schema["required"], []any{"kb_id", "document_id"}) {
				t.Fatal("required document scope lost", tool)
			}
		}
	}
	list := call("kb_list", map[string]any{})["result"].(map[string]any)["structuredContent"].(map[string]any)
	if list["total_count"] != float64(2) {
		t.Fatal(list)
	}
	for _, args := range []map[string]any{{"query": "question"}, {"query": "question", "kb_ids": []string{}}, {"query": "question", "kb_ids": []string{kbB}}} {
		result := call("kb_search", args)
		if result["error"] != nil {
			t.Fatal(result)
		}
		ids := result["result"].(map[string]any)["structuredContent"].(map[string]any)["kb_ids"].([]any)
		if len(ids) == 0 {
			t.Fatal("search lost scope")
		}
		for _, id := range ids {
			if id != kbA && id != kbB {
				t.Fatal("search widened scope", ids)
			}
		}
	}
	for _, request := range []struct {
		name string
		args map[string]any
	}{
		{"kb_search", map[string]any{"query": "x", "kb_ids": []string{kbC}}},
		{"kb_search", map[string]any{"query": "x", "kb_ids": nil}},
		{"kb_list_documents", map[string]any{"kb_id": kbC}},
		{"kb_create_document", map[string]any{"kb_id": kbC, "content": "x"}},
		{"future_unscoped_tool", map[string]any{}},
	} {
		mu.Lock()
		before := len(calls)
		mu.Unlock()
		if result := call(request.name, request.args); result["error"] == nil {
			t.Fatal("out-of-scope call accepted", result)
		}
		mu.Lock()
		after := len(calls)
		mu.Unlock()
		if after != before {
			t.Fatal("invalid scope forwarded upstream")
		}
	}
	for _, name := range []string{"kb_get_document", "kb_update_document", "kb_delete_document"} {
		for _, args := range []map[string]any{
			{"document_id": "inside"},
			{"kb_id": nil, "document_id": "inside"},
			{"kb_id": []string{kbA}, "document_id": "inside"},
			{"kb_id": kbC, "document_id": "outside"},
			{"kb_id": kbA},
			{"kb_id": kbA, "document_id": " "},
			{"kb_id": kbA, "document_id": 1},
		} {
			mu.Lock()
			before := len(calls)
			mu.Unlock()
			if result := call(name, args); result["error"] == nil {
				t.Fatal("invalid document scope accepted", name, args, result)
			}
			mu.Lock()
			after := len(calls)
			mu.Unlock()
			if after != before {
				t.Fatal("invalid document request forwarded", name, args)
			}
		}
		for _, id := range []string{"inside", "outside"} {
			args := map[string]any{"kb_id": kbA, "document_id": id}
			switch name {
			case "kb_get_document":
				args["include_content"] = true
			case "kb_update_document":
				args["title"], args["content"] = "New title", "New content"
			}
			mu.Lock()
			before := len(calls)
			mu.Unlock()
			result := call(name, args)
			if result["error"] != nil {
				t.Fatal(result)
			}
			toolResult := result["result"].(map[string]any)
			if (toolResult["isError"] == true) != (id == "outside") {
				t.Fatal("server ownership result lost", name, args, result)
			}
			mu.Lock()
			sent := append([]map[string]any{}, calls[before:]...)
			mu.Unlock()
			if len(sent) != 1 || sent[0]["name"] != name || !reflect.DeepEqual(sent[0]["arguments"], args) {
				t.Fatal("document operation did not forward exactly once with both IDs", name, sent)
			}
		}
	}
	for _, id := range []string{"mismatched-kb", "mismatched-document"} {
		result := call("kb_get_document", map[string]any{"kb_id": kbA, "document_id": id, "include_content": true})
		if result["error"] == nil || result["result"] != nil {
			t.Fatal("mismatched document response exposed", result)
		}
	}
	newBound := gateway.Bind("session", server, []string{kbB})
	if status, _ := rpc(bound, "ping", map[string]any{}); status != http.StatusUnauthorized {
		t.Fatal("old scope remains usable")
	}
	if status, result := rpc(newBound, "ping", map[string]any{}); status != http.StatusOK || result["error"] != nil {
		t.Fatal(result)
	}
	gateway.Forget("session")
	if status, _ := rpc(newBound, "ping", map[string]any{}); status != http.StatusUnauthorized {
		t.Fatal("closed session remains usable")
	}
}

func TestGatewayForwardsDocumentsWithoutDiscovery(t *testing.T) {
	for _, name := range []string{"kb_get_document", "kb_update_document", "kb_delete_document"} {
		t.Run(name, func(t *testing.T) {
			var mu sync.Mutex
			var requests []string
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var input struct {
					Method string         `json:"method"`
					Params map[string]any `json:"params"`
				}
				if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
					t.Error(err)
					return
				}
				mu.Lock()
				requests = append(requests, input.Method)
				mu.Unlock()
				if input.Method != "tools/call" || input.Params["name"] != name {
					t.Error("unexpected preflight request", input)
					http.Error(w, "unexpected preflight", http.StatusBadRequest)
					return
				}
				args := input.Params["arguments"].(map[string]any)
				result := toolResult(map[string]any{"id": args["document_id"], "kb_id": args["kb_id"]})
				_ = json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": 1, "result": result})
			}))
			defer upstream.Close()
			gateway := New(nil, "me")
			local := httptest.NewServer(gateway)
			defer local.Close()
			gateway.Attach(local.URL)
			bound := gateway.Bind("session", engine.MCPServer{URL: upstream.URL}, []string{kbA})
			args := map[string]any{"kb_id": kbA, "document_id": "inside"}
			if name == "kb_update_document" {
				args["title"] = "New title"
			}
			status, result := gatewayRPC(t, bound, "tools/call", map[string]any{"name": name, "arguments": args})
			if status != http.StatusOK || result["error"] != nil {
				t.Fatal(result)
			}
			mu.Lock()
			sent := append([]string{}, requests...)
			mu.Unlock()
			if !reflect.DeepEqual(sent, []string{"tools/call"}) {
				t.Fatal("document call must forward once without discovery", sent)
			}
		})
	}
}

func TestGatewayRevocationCancelsInFlightRequest(t *testing.T) {
	started, cancelled := make(chan struct{}), make(chan struct{})
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		close(started)
		<-r.Context().Done()
		close(cancelled)
	}))
	defer upstream.Close()
	gateway := New(nil, "me")
	gateway.Attach("http://127.0.0.1")
	server := gateway.Bind("s", engine.MCPServer{URL: upstream.URL}, []string{kbA})
	done := make(chan struct{})
	go func() {
		defer close(done)
		r := httptest.NewRequest(http.MethodPost, Path, strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"ping"}`))
		r.Header.Set("Authorization", server.Headers["Authorization"])
		gateway.ServeHTTP(httptest.NewRecorder(), r)
	}()
	select {
	case <-started:
	case <-t.Context().Done():
		t.Fatal("request did not start")
	}
	gateway.Forget("s")
	select {
	case <-cancelled:
	case <-t.Context().Done():
		t.Fatal("request was not cancelled")
	}
	<-done
}
