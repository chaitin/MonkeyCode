// [INPUT]: 依赖同一 MCP gateway 的详情、目录和创建工具。
// [OUTPUT]: 验证执行期统一使用 GatewayKey、列表标签范围、分页、撤权及创建库不扩大范围。
// [POS]: 无范围查询的授权回归；OAuth 回调仅供选库预检，不得参与工具执行。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package knowledge

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"reflect"
	"sync/atomic"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
)

func TestSelectionListsTagsAndCreationKeepSessionScope(t *testing.T) {
	var revoked atomic.Bool
	var creates, gets, unexpected, oauth atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.RequestURI() != "/prefix/mcp/kb?configured=1" || r.Header.Get("Authorization") != "Bearer gateway-secret" || r.Header.Get("X-MonkeyAI-Resource-Version") != "catalog" {
			t.Error("gateway address or credentials changed", r.URL)
		}
		if r.Header.Get("Cookie") != "" || r.Header.Get("X-Untrusted") != "" {
			t.Error("caller header reached gateway")
		}
		var request struct {
			ID     json.RawMessage `json:"id"`
			Method string          `json:"method"`
			Params struct {
				Name      string `json:"name"`
				Arguments struct {
					KbID string `json:"kb_id"`
				} `json:"arguments"`
			} `json:"params"`
		}
		_ = json.NewDecoder(r.Body).Decode(&request)
		w.Header().Set("Content-Type", "application/json")
		if request.Method == "tools/list" {
			writeCatalog(w, fixtureCatalog)
			return
		}
		reply := func(result any) {
			_ = json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": request.ID, "result": result})
		}
		switch request.Params.Name {
		case "kb_create":
			creates.Add(1)
			reply(toolResult(map[string]any{"id": kbC}))
		case "kb_get":
			gets.Add(1)
			id := request.Params.Arguments.KbID
			if id != kbA && id != kbB {
				t.Error("unselected library queried", id)
			}
			if revoked.Load() && id == kbB {
				reply(map[string]any{"isError": true, "structuredContent": map[string]any{"code": "kb_not_found"}})
				return
			}
			name, ownership, user := "Alpha", "system", "someone"
			tags := []any{map[string]any{"id": "tag-z", "name": "Zulu"}, map[string]any{"id": "tag-a", "name": "alpha"}}
			if id == kbB {
				name, ownership, user = "Beta", "user", "me"
				tags = []any{map[string]any{"id": "tag-a", "name": "alpha"}}
			}
			reply(toolResult(map[string]any{"id": id, "enabled": true, "name": name, "ownership_type": ownership, "user": map[string]any{"id": user}, "tags": tags, "revision": json.Number("9007199254740993")}))
		default:
			unexpected.Add(1)
			t.Error("unrestricted tool or operation forwarded", request.Params.Name)
		}
	}))
	defer upstream.Close()
	g := New(func(_ context.Context, id string) (map[string]any, error) {
		oauth.Add(1)
		return nil, errors.New("OAuth is unavailable during MCP execution")
	}, "me")
	local := httptest.NewServer(g)
	defer local.Close()
	g.Attach(local.URL)
	bound := g.Bind("s", "", engine.MCPServer{URL: upstream.URL + "/prefix/mcp/kb?configured=1", Headers: map[string]string{"Authorization": "Bearer gateway-secret", "X-MonkeyAI-Resource-Version": "catalog"}}, []string{kbB, kbA})
	discover(t, bound)
	payload := func(name string, args any) map[string]any {
		t.Helper()
		result := callTool(t, bound, name, args)
		if result["error"] != nil {
			t.Fatal(result)
		}
		return result["result"].(map[string]any)["structuredContent"].(map[string]any)
	}
	for _, test := range []struct {
		args  map[string]any
		ids   []string
		total string
	}{
		{map[string]any{}, []string{kbA, kbB}, "2"},
		{map[string]any{"owner": "mine"}, []string{kbB}, "1"},
		{map[string]any{"owner": "team"}, []string{kbA}, "1"},
		{map[string]any{"owner": "shared"}, []string{}, "0"},
		{map[string]any{"q": "ALPHA"}, []string{kbA}, "1"},
		{map[string]any{"tag_ids": []string{"tag-z"}}, []string{kbA}, "1"},
		{map[string]any{"page": 2, "page_size": 1}, []string{kbB}, "2"},
	} {
		out := payload("kb_list", test.args)
		ids := []string{}
		for _, value := range out["knowledge_bases"].([]any) {
			ids = append(ids, value.(map[string]any)["id"].(string))
			if value.(map[string]any)["revision"] != json.Number("9007199254740993") {
				t.Fatal("MCP metadata precision lost", value)
			}
		}
		if !reflect.DeepEqual(ids, test.ids) || out["total_count"] != json.Number(test.total) {
			t.Fatal(test, out)
		}
	}
	tags := payload("kb_list_tags", map[string]any{})["tags"].([]any)
	if len(tags) != 2 || tags[0].(map[string]any)["id"] != "tag-a" || tags[1].(map[string]any)["id"] != "tag-z" {
		t.Fatal("tags not scoped/deduplicated/sorted", tags)
	}
	if out := payload("kb_list_tags", nil); !reflect.DeepEqual(out["tags"], tags) {
		t.Fatal("null arguments changed parameterless query", out)
	}
	if out := callTool(t, bound, "kb_list_tags", map[string]any{"kb_ids": []string{kbC}}); out["error"] == nil {
		t.Fatal("tag arguments accepted")
	}
	if gets.Load() == 0 {
		t.Fatal("metadata not read live")
	}
	out := payload("kb_create", map[string]any{"name": "new"})
	if out["id"] != kbC || creates.Load() != 1 {
		t.Fatal("create did not execute once", out)
	}
	for _, name := range []string{"kb_get", "kb_create_document"} {
		if out := callTool(t, bound, name, map[string]any{"kb_id": kbC}); out["error"] == nil {
			t.Fatal("new library implicitly selected", out)
		}
	}
	if out := payload("kb_list", map[string]any{}); out["total_count"] != json.Number("2") {
		t.Fatal("selection changed", out)
	}
	revoked.Store(true)
	for _, name := range []string{"kb_list", "kb_list_tags"} {
		out := callTool(t, bound, name, map[string]any{})
		result, _ := out["result"].(map[string]any)
		if result["isError"] != true || result["structuredContent"].(map[string]any)["code"] != "kb_not_found" || out["id"] != json.Number("7") {
			t.Fatal("gateway permission error or original request ID lost", out)
		}
	}
	if unexpected.Load() != 0 || oauth.Load() != 0 {
		t.Fatal("tool execution escaped gateway", unexpected.Load(), oauth.Load())
	}
}

func TestPolicyRejectsUnscopedTransport(t *testing.T) {
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { calls.Add(1) }))
	defer upstream.Close()
	g := localGateway(t)
	bound := g.Bind("s", "", engine.MCPServer{URL: upstream.URL}, []string{kbA})
	response := gatewayRequest(t, bound, http.MethodGet, "", nil)
	if response.StatusCode != http.StatusMethodNotAllowed || calls.Load() != 0 {
		t.Fatal("account-wide stream exposed")
	}
}
