// [INPUT]: 依赖当前十八项工具的范围 schema、未来工具夹具和真实 HTTP 代理。
// [OUTPUT]: 验证动态发现、分页刷新、越界拒绝、大小写绕过及批量参数和数字精度。
// [POS]: 本地范围策略回归；不复制服务端文档业务校验。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package knowledge

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
)

// 与 MonkeyCode PR #1539 的顶层范围及批量参数声明一致。
const fixtureCatalog = `{"tools":[
{"name":"kb_list","inputSchema":{"type":"object","properties":{}}},
{"name":"kb_list_tags","inputSchema":{"type":"object","properties":{}}},
{"name":"kb_create","inputSchema":{"type":"object","properties":{"name":{"type":"string"}},"required":["name"]}},
{"name":"kb_search","inputSchema":{"type":"object","properties":{"kb_ids":{"type":"array","items":{"type":"string"}},"query":{"type":"string"}},"required":["query"]}},
{"name":"kb_list_documents","inputSchema":{"type":"object","properties":{"kb_id":{"type":"string"}},"required":["kb_id"]}},
{"name":"kb_get_document","inputSchema":{"type":"object","properties":{"kb_id":{"type":"string"},"document_id":{"type":"string"}},"required":["kb_id","document_id"]}},
{"name":"kb_create_document","inputSchema":{"type":"object","properties":{"kb_id":{"type":"string"}},"required":["kb_id","title","content"]}},
{"name":"kb_update_document","inputSchema":{"type":"object","properties":{"kb_id":{"type":"string"}},"required":["kb_id","document_id"]}},
{"name":"kb_delete_document","inputSchema":{"type":"object","properties":{"kb_id":{"type":"string"},"ids":{"type":"array","items":{"type":"string"}},"document_id":{"type":"string"}},"required":["kb_id"],"oneOf":[{"required":["ids"]},{"required":["document_id"]}]}},
{"name":"kb_upload_image","inputSchema":{"type":"object","properties":{"kb_id":{"type":"string"},"data_base64":{"type":"string"}},"required":["kb_id","data_base64"],"additionalProperties":false}},
{"name":"kb_create_folder","inputSchema":{"type":"object","properties":{"kb_id":{"type":"string"}},"required":["kb_id","title"]}},
{"name":"kb_get","inputSchema":{"type":"object","properties":{"kb_id":{"type":"string"}},"required":["kb_id"]}},
{"name":"kb_list_permissions","inputSchema":{"type":"object","properties":{"kb_id":{"type":"string"}},"required":["kb_id"]}},
{"name":"kb_get_image","inputSchema":{"type":"object","properties":{"kb_id":{"type":"string"}},"required":["kb_id","name"]}},
{"name":"kb_list_chunks","inputSchema":{"type":"object","properties":{"kb_id":{"type":"string"}},"required":["kb_id","document_id"]}},
{"name":"kb_update","inputSchema":{"type":"object","properties":{"kb_id":{"type":"string"}},"required":["kb_id","name","expected_revision"]}},
{"name":"kb_move_document","inputSchema":{"type":"object","properties":{"kb_id":{"type":"string"},"ids":{"type":"array","items":{"type":"string"}}},"required":["kb_id"],"oneOf":[{"required":["ids"]},{"required":["document_id"]}]}},
{"name":"kb_restudy_document","inputSchema":{"type":"object","properties":{"kb_id":{"type":"string"}},"required":["kb_id"]}},
{"name":"future_single","annotations":{"readOnlyHint":false},"inputSchema":{"type":"object","properties":{"kb_id":{"type":"string"}},"required":["kb_id"]}},
{"name":"future_many","inputSchema":{"type":"object","properties":{"kb_ids":{"type":"array","items":{"type":"string"}}}}},
{"name":"future_unscoped","inputSchema":{"type":"object","properties":{}}},
{"name":"future_optional","inputSchema":{"type":"object","properties":{"kb_id":{"type":"string"}}}},
{"name":"future_nested","inputSchema":{"type":"object","properties":{"target":{"type":"object","properties":{"kb_id":{"type":"string"}}}}}},
{"name":"future_ref","inputSchema":{"$ref":"#/defs/scoped"}}
],"nextCursor":"next-page","_meta":{"revision":9007199254740993}}`

func writeCatalog(w http.ResponseWriter, catalog string) {
	w.Header().Set("Content-Type", "application/json")
	_, _ = io.WriteString(w, `{"jsonrpc":"2.0","id":1,"result":`+catalog+`}`)
}

func rpcBody(method string, params any) string {
	data, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 7, "method": method, "params": params})
	return string(data)
}

func rpcResult(t *testing.T, response *http.Response) map[string]any {
	t.Helper()
	body := responseText(t, response)
	var result map[string]any
	decoder := json.NewDecoder(strings.NewReader(body))
	decoder.UseNumber()
	if response.StatusCode != http.StatusOK || decoder.Decode(&result) != nil {
		t.Fatal(response.StatusCode, body)
	}
	return result
}

func discover(t *testing.T, bound engine.MCPServer) map[string]any {
	t.Helper()
	result := rpcResult(t, gatewayRequest(t, bound, http.MethodPost, rpcBody("tools/list", map[string]any{}), nil))
	if result["error"] != nil {
		t.Fatal(result)
	}
	return result["result"].(map[string]any)
}

func callTool(t *testing.T, bound engine.MCPServer, name string, args any) map[string]any {
	t.Helper()
	return rpcResult(t, gatewayRequest(t, bound, http.MethodPost, rpcBody("tools/call", map[string]any{"name": name, "arguments": args}), nil))
}

func TestPolicyDiscoversCurrentAndFutureScopedTools(t *testing.T) {
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/mcp/kb" {
			t.Error("invented endpoint", r.URL)
		}
		body, _ := io.ReadAll(r.Body)
		var request struct {
			Method string
			Params json.RawMessage
		}
		_ = json.Unmarshal(body, &request)
		if request.Method == "tools/list" {
			writeCatalog(w, fixtureCatalog)
			return
		}
		calls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"jsonrpc":"2.0","id":7,"result":`+string(request.Params)+`}`)
	}))
	defer upstream.Close()
	gateway := localGateway(t)
	bound := gateway.Bind("s", "", engine.MCPServer{URL: upstream.URL + "/mcp/kb"}, []string{kbB, kbA})
	if result := callTool(t, bound, "future_single", map[string]any{"kb_id": kbA}); result["error"] == nil || calls.Load() != 0 {
		t.Fatal("call without discovery accepted", result)
	}
	directory := discover(t, bound)
	tools := directory["tools"].([]any)
	if len(tools) != 20 || directory["nextCursor"] != "next-page" || directory["_meta"].(map[string]any)["revision"] != json.Number("9007199254740993") {
		t.Fatal("catalog metadata lost", directory)
	}
	for _, raw := range tools {
		tool := raw.(map[string]any)
		name := tool["name"].(string)
		properties := tool["inputSchema"].(map[string]any)["properties"].(map[string]any)
		if property, ok := properties["kb_id"].(map[string]any); ok {
			if !reflect.DeepEqual(property["enum"], []any{kbA, kbB}) {
				t.Fatal("scope not visible", tool)
			}
			if name == imageUploadTool {
				continue // 图片文件转换由 image_upload_test.go 覆盖。
			}
			args := map[string]any{"kb_id": kbA, "document_id": "doc", "ids": []string{"doc"}, "expected_revisions": map[string]any{"doc": json.Number("9007199254740993")}, "parent_id": nil}
			result := callTool(t, bound, name, args)
			if result["error"] != nil || !reflect.DeepEqual(result["result"].(map[string]any)["arguments"].(map[string]any)["expected_revisions"], args["expected_revisions"]) {
				t.Fatal("business parameters changed", name, result)
			}
		}
	}
	for _, name := range []string{"kb_search", "future_many"} {
		for _, args := range []map[string]any{{"query": "x", "revision": json.Number("9007199254740993")}, {"kb_ids": []string{}}, {"kb_ids": []string{kbB}}} {
			result := callTool(t, bound, name, args)
			if result["error"] != nil {
				t.Fatal(result)
			}
			out := result["result"].(map[string]any)["arguments"].(map[string]any)
			ids := out["kb_ids"].([]any)
			if len(ids) == 0 {
				t.Fatal("empty scope forwarded")
			}
			for _, id := range ids {
				if id != kbA && id != kbB {
					t.Fatal("scope widened", ids)
				}
			}
			if args["revision"] != nil && out["revision"] != args["revision"] {
				t.Fatal("precision lost", out)
			}
		}
	}
	before := calls.Load()
	for _, test := range []struct {
		name string
		args any
	}{
		{"future_unscoped", map[string]any{"kb_id": kbA}},
		{"future_optional", map[string]any{"kb_id": kbA}},
		{"future_nested", map[string]any{"kb_id": kbA}},
		{"future_ref", map[string]any{"kb_id": kbA}},
		{"never_listed", map[string]any{"kb_id": kbA}},
		{"kb_get", map[string]any{}},
		{"kb_get", map[string]any{"kb_id": kbC}},
		{"kb_get", map[string]any{"kb_id": nil}},
		{"kb_get", map[string]any{"kb_id": []string{kbA}}},
		{"kb_get", map[string]any{"kb_id": kbA, "KB_ID": kbC}},
		{"kb_get", map[string]any{"kb_id": kbA, "kb_ids": []string{kbC}}},
		{"kb_search", map[string]any{"kb_ids": []string{kbC}}},
		{"kb_search", map[string]any{"kb_ids": nil}},
		{"kb_search", map[string]any{"kb_ids": []any{nil}}},
		{"kb_search", map[string]any{"KB_IDS": []string{kbC}}},
		{"future_single", nil},
	} {
		if result := callTool(t, bound, test.name, test.args); result["error"] == nil {
			t.Fatal("unsafe call accepted", test, result)
		}
	}
	for _, body := range []string{
		rpcBody("resources/read", map[string]any{"uri": "kb:" + kbC}),
		rpcBody("prompts/get", map[string]any{"name": "all"}),
		`{"jsonrpc":"2.0","id":1,"method":"ping","Method":"tools/call","params":{"name":"future_single","arguments":{"kb_id":"` + kbC + `"}}}`,
		`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"future_single","Name":"future_unscoped","arguments":{"kb_id":"` + kbA + `"}}}`,
		`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"future_single","arguments":{"kb_id":"` + kbA + `"},"Arguments":{"kb_id":"` + kbC + `"}}}`,
	} {
		if result := rpcResult(t, gatewayRequest(t, bound, http.MethodPost, body, nil)); result["error"] == nil {
			t.Fatal("unscoped protocol accepted", result)
		}
	}
	if calls.Load() != before {
		t.Fatal("rejected request reached server", calls.Load(), before)
	}
}

func TestPolicyCatalogPaginationRefreshAndToolFilters(t *testing.T) {
	var refresh atomic.Bool
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		var input struct {
			Method string
			Params struct{ Cursor string }
		}
		_ = json.Unmarshal(body, &input)
		if input.Method != "tools/list" {
			calls.Add(1)
			_, _ = io.WriteString(w, `{"result":{}}`)
			return
		}
		if refresh.Load() {
			writeCatalog(w, `{"tools":[]}`)
			return
		}
		if input.Params.Cursor == "next-page" {
			writeCatalog(w, `{"tools":[{"name":"page_two","inputSchema":{"properties":{"kb_id":{"type":"string"}},"required":["kb_id"]}}]}`)
			return
		}
		writeCatalog(w, fixtureCatalog)
	}))
	defer upstream.Close()
	g := localGateway(t)
	server := engine.MCPServer{URL: upstream.URL, ToolStates: map[string]bool{"kb_update": false}, ToolFilter: &engine.ToolFilter{Whitelist: []string{"kb_get", "kb_update", "future_single", "page_two"}, Blacklist: []string{"future_single"}}}
	bound := g.Bind("s", "", server, []string{kbA})
	// Bind 复制配置，之后更改调用方对象不扩大已经签发的凭据。
	server.ToolStates["kb_update"] = true
	server.ToolFilter.Blacklist = nil
	directory := discover(t, bound)
	if len(directory["tools"].([]any)) != 1 {
		t.Fatal("tool filter ignored", directory)
	}
	for _, name := range []string{"kb_update", "future_single", "page_two"} {
		if out := callTool(t, bound, name, map[string]any{"kb_id": kbA}); out["error"] == nil {
			t.Fatal("undiscovered or disabled tool accepted", name)
		}
	}
	page := rpcResult(t, gatewayRequest(t, bound, http.MethodPost, rpcBody("tools/list", map[string]any{"cursor": "next-page"}), nil))
	if len(page["result"].(map[string]any)["tools"].([]any)) != 1 {
		t.Fatal(page)
	}
	for _, name := range []string{"kb_get", "page_two"} {
		if out := callTool(t, bound, name, map[string]any{"kb_id": kbA}); out["error"] != nil {
			t.Fatal("page lost", out)
		}
	}
	refresh.Store(true)
	discover(t, bound)
	if out := callTool(t, bound, "page_two", map[string]any{"kb_id": kbA}); out["error"] == nil || calls.Load() != 2 {
		t.Fatal("stale rule survived refresh", out, calls.Load())
	}
}

func TestPolicyHintsWrongScopeFieldName(t *testing.T) {
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		var request struct {
			Method string
			Params json.RawMessage
		}
		_ = json.Unmarshal(body, &request)
		if request.Method == "tools/list" {
			writeCatalog(w, fixtureCatalog)
			return
		}
		calls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"jsonrpc":"2.0","id":7,"result":`+string(request.Params)+`}`)
	}))
	defer upstream.Close()
	bound := localGateway(t).Bind("s", "", engine.MCPServer{URL: upstream.URL}, []string{kbA})
	discover(t, bound)
	for _, test := range []struct {
		name, message string
		args          map[string]any
	}{
		{"kb_search", "kb_search 工具需要将知识库 ID 作为数组传入 kb_ids 字段，请重试", map[string]any{"query": "x", "kb_id": kbA}},
		{"future_many", "future_many 工具需要将知识库 ID 作为数组传入 kb_ids 字段，请重试", map[string]any{"kb_id": kbA}},
		{"kb_get", "kb_get 工具只支持传入单一知识库 ID 到 kb_id 字段，请重试", map[string]any{"kb_ids": []string{kbA}}},
		{"kb_list_documents", "kb_list_documents 工具只支持传入单一知识库 ID 到 kb_id 字段，请重试", map[string]any{"kb_id": kbA, "kb_ids": []string{kbA}}},
	} {
		t.Run(test.name, func(t *testing.T) {
			result := callTool(t, bound, test.name, test.args)
			failure, _ := result["error"].(map[string]any)
			if failure == nil || failure["message"] != test.message {
				t.Fatalf("%s 应提示正确字段: %v", test.name, result)
			}
		})
	}
	// 取值越界、缺少必填字段仍用统一范围错误，不能被字段提示覆盖。
	for _, test := range []struct {
		name string
		args map[string]any
	}{
		{"kb_search", map[string]any{"query": "x", "kb_ids": []string{kbC}}},
		{"kb_get", map[string]any{"kb_id": kbC}},
		{"kb_get", map[string]any{}},
	} {
		result := callTool(t, bound, test.name, test.args)
		failure, _ := result["error"].(map[string]any)
		if failure == nil || failure["message"] != errScope.Error() {
			t.Fatalf("%s 应保留范围错误: %v", test.name, result)
		}
	}
	if calls.Load() != 0 {
		t.Fatal("字段名误用不应到达服务端", calls.Load())
	}
}
