// [INPUT]: 依赖会话范围网关、真实 HTTP 和服务端版本化 MCP 契约。
// [OUTPUT]: 验证协作版本字段与权限错误原样转发，不增加文档归属查询。
// [POS]: 知识库 MCP 直通边界回归；服务端负责内容权限与版本冲突。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package knowledge

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
)

func TestGatewayForwardsCollaborationVersionsAndDenials(t *testing.T) {
	var catalog map[string]any
	if err := json.Unmarshal([]byte(fixtureCatalog), &catalog); err != nil {
		t.Fatal(err)
	}
	for _, value := range catalog["tools"].([]any) {
		tool := value.(map[string]any)
		if tool["name"] == "kb_update_document" || tool["name"] == "kb_delete_document" {
			schema := tool["inputSchema"].(map[string]any)
			schema["properties"].(map[string]any)["expected_revision"] = map[string]any{"type": "integer", "minimum": 1, "description": "Version read before editing"}
		}
	}
	calls, lookups := 0, 0
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			t.Error("unexpected document discovery", r.Method, r.URL)
		}
		var input struct {
			Method string         `json:"method"`
			Params map[string]any `json:"params"`
		}
		_ = json.NewDecoder(r.Body).Decode(&input)
		var result any
		if input.Method == "tools/list" {
			result = catalog
		} else {
			calls++
			args := input.Params["arguments"].(map[string]any)
			if input.Method != "tools/call" || args["expected_revision"] != float64(7) || args["kb_id"] != kbA || args["document_id"] != "document" {
				t.Error("arguments rewritten or extra probe", input)
			}
			result = map[string]any{"isError": true, "content": []any{map[string]any{"type": "text", "text": "document_revision_conflict"}}}
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": 1, "result": result})
	}))
	defer upstream.Close()
	gateway := New(func(context.Context, string) (map[string]any, error) {
		lookups++
		return map[string]any{"id": kbA, "enabled": true}, nil
	}, "me")
	local := httptest.NewServer(gateway)
	defer local.Close()
	gateway.Attach(local.URL)
	bound := gateway.Bind("session", engine.MCPServer{URL: upstream.URL}, []string{kbA})
	_, directory := gatewayRPC(t, bound, "tools/list", map[string]any{})
	for _, value := range directory["result"].(map[string]any)["tools"].([]any) {
		tool := value.(map[string]any)
		if tool["name"] == "kb_update_document" || tool["name"] == "kb_delete_document" {
			property := tool["inputSchema"].(map[string]any)["properties"].(map[string]any)["expected_revision"]
			if !reflect.DeepEqual(property, map[string]any{"type": "integer", "minimum": float64(1), "description": "Version read before editing"}) {
				t.Fatal("server schema lost", property)
			}
		}
	}
	for _, name := range []string{"kb_update_document", "kb_delete_document"} {
		_, result := gatewayRPC(t, bound, "tools/call", map[string]any{"name": name, "arguments": map[string]any{"kb_id": kbA, "document_id": "document", "expected_revision": 7, "content": "draft"}})
		if result["result"].(map[string]any)["isError"] != true {
			t.Fatal("server conflict hidden", result)
		}
	}
	if calls != 2 || lookups != 0 {
		t.Fatal("extra discovery or replay", calls, lookups)
	}
}
