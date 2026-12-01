// [INPUT]: 依赖真实 ACP 连接、账号身份和知识库 HTTP 替身。
// [OUTPUT]: 验证资源策略账号归属、拒绝重定向、直接 404/405 兼容，以及知识库授权与协作错误。
// [POS]: 知识库账号代理的权限回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	configsync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
	"github.com/google/uuid"
)

func TestKnowledgeSharingThroughACP(t *testing.T) {
	a, _ := configApp(t, access.SessionRead, access.ResourcesManage)
	id, recipient := uuid.NewString(), uuid.NewString()
	var writes []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Method == http.MethodGet && r.URL.Path == "/api/v1/kb/"+id {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id": id, "ownership_type": "user", "user": map[string]any{"id": a.opts.UserID},
				"grants":       []any{map[string]any{"user_id": recipient}},
				"shared_users": []any{map[string]any{"id": recipient, "name": "Alice"}},
			})
			return
		}
		if r.URL.Path == "/api/v1/resources/shares" {
			var body struct {
				Resources []struct{ Type, ID string } `json:"resources"`
				Users     []string                    `json:"user_ids"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Error(err)
			}
			if len(body.Resources) != 1 || body.Resources[0].Type != "kb" || body.Resources[0].ID != id || len(body.Users) != 1 || body.Users[0] != recipient {
				t.Errorf("incorrect knowledge grant: %+v", body)
			}
			writes = append(writes, r.Method)
			w.WriteHeader(http.StatusNoContent)
			return
		}
		t.Errorf("unexpected request: %s %s", r.Method, r.URL)
		w.WriteHeader(http.StatusNotFound)
	}))
	defer server.Close()
	api := controlplane.New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
	defer api.Stop()
	a.resourceClient = controlplane.NewResourceClient(api, a.opts.UserID)
	a.configSync = configsync.New(configsync.Options{API: api, UserID: a.opts.UserID, Keys: expertImportKeys{}})
	wire := newRemoteTestTransport()
	conn := a.Connect(t.Context(), wire, false)
	defer conn.Close()
	read := wire.call(t, "_monkeyai/resources/recipients", map[string]any{"kind": "kb", "id": id})
	if read.Error != nil {
		t.Fatal(read.Error)
	}
	var recipients controlplane.ResourceRecipients
	if err := json.Unmarshal(read.Result, &recipients); err != nil || len(recipients.Users) != 1 || recipients.Users[0].ID != recipient {
		t.Fatalf("unexpected recipients: %+v (%v)", recipients, err)
	}
	for _, remove := range []bool{false, true} {
		reply := wire.call(t, "_monkeyai/resources/share", map[string]any{"kind": "kb", "id": id, "user_ids": []string{recipient}, "remove": remove})
		if reply.Error != nil {
			t.Fatal(reply.Error)
		}
		var result map[string]any
		if err := json.Unmarshal(reply.Result, &result); err != nil || result["config"] == nil {
			t.Fatalf("sharing lost its configuration receipt: %s (%v)", reply.Result, err)
		}
	}
	if len(writes) != 2 || writes[0] != http.MethodPost || writes[1] != http.MethodDelete {
		t.Fatalf("unexpected writes: %v", writes)
	}
}

func TestKnowledgeListAllThroughACP(t *testing.T) {
	id, user := uuid.NewString(), uuid.NewString()
	requests := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		if r.Method != http.MethodGet || r.URL.Path != "/api/v1/kb" || r.URL.Query().Get("owner") != "all" || r.URL.Query().Get("q") != "产品" {
			t.Errorf("unexpected knowledge query: %s %s", r.Method, r.URL)
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"knowledge_bases": []any{map[string]any{"id": id, "name": "产品文档", "enabled": true}}, "total_count": 1, "page": 1, "page_size": 20, "version": "fixture"})
	}))
	defer server.Close()
	api := controlplane.New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
	defer api.Stop()
	a := &App{opts: Options{UserID: user}, api: api, router: jsonrpc.NewRouter(), clients: session.NewRegistry(nil)}
	a.resourceClient = controlplane.NewResourceClient(api, user)
	a.registerKnowledge()
	wire := newRemoteTestTransport()
	conn := a.Connect(t.Context(), wire, false)
	defer conn.Close()
	p := map[string]any{"serverUrl": server.URL, "userId": user, "owner": "all", "page": 1, "page_size": 20, "q": "产品"}
	reply := wire.call(t, "_monkeyai/kb/list", p)
	if reply.Error != nil {
		t.Fatalf("all knowledge query rejected before listing: %+v", reply.Error)
	}
	var result map[string]any
	if err := json.Unmarshal(reply.Result, &result); err != nil {
		t.Fatal(err)
	}
	items := result["knowledge_bases"].([]any)
	if len(items) != 1 || items[0].(map[string]any)["id"] != id || requests != 1 {
		t.Fatalf("unexpected knowledge list: %+v (requests=%d)", result, requests)
	}
	p["owner"] = "invalid"
	if rejected := wire.call(t, "_monkeyai/kb/list", p); rejected.Error == nil || requests != 1 {
		t.Fatal("invalid owner was not rejected before HTTP")
	}
}

func TestKnowledgeAccountScopeAndOldServer(t *testing.T) {
	requests := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { requests++; w.WriteHeader(404) }))
	defer server.Close()
	api := controlplane.New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
	defer api.Stop()
	user := uuid.NewString()
	a := &App{opts: Options{UserID: user}, api: api, router: jsonrpc.NewRouter(), clients: session.NewRegistry(nil)}
	a.resourceClient = controlplane.NewResourceClient(api, user)
	a.registerKnowledge()
	wire := newRemoteTestTransport()
	conn := a.Connect(t.Context(), wire, false)
	defer conn.Close()
	p := map[string]any{"serverUrl": server.URL, "userId": user, "owner": "team", "page": 1, "page_size": 20}
	for _, field := range []string{"serverUrl", "userId"} {
		old := p[field]
		p[field] = "other"
		if reply := wire.call(t, "_monkeyai/kb/list", p); reply.Error == nil {
			t.Fatal("old account accepted")
		}
		p[field] = old
	}
	if requests != 0 {
		t.Fatal("old account reached server")
	}
	if reply := wire.call(t, "_monkeyai/kb/list", p); reply.Error == nil || reply.Error.Data.(map[string]any)["reason"] != "knowledge_unavailable" {
		t.Fatal(reply.Error)
	}
	for _, action := range []string{"list", "get", "save", "delete", "permissions/list", "permissions/update", "documents/restudy", "documents/list", "documents/get", "documents/save", "documents/delete", "documents/move", "documents/batch"} {
		if _, allowed := remoteScope("_monkeyai/kb/"+action, nil); allowed {
			t.Fatal("remote execution can access account knowledge")
		}
	}
}

func TestKnowledgeCollaborationThroughACP(t *testing.T) {
	id, user, doc := uuid.NewString(), uuid.NewString(), uuid.NewString()
	status, code, requests := 412, "document_revision_conflict", 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		if r.Method == http.MethodGet && r.URL.Path == "/api/v1/kb/"+id {
			w.Header().Set("ETag", `"9"`)
			_ = json.NewEncoder(w).Encode(map[string]any{"id": id, "revision": 9, "permissions": map[string]any{"can_read": true, "can_write_content": true, "can_manage_permissions": true}})
			return
		}
		if r.URL.Path == "/api/v1/kb/permissions/list" {
			w.Header().Set("ETag", `"9"`)
			_ = json.NewEncoder(w).Encode(map[string]any{"revision": 9, "grants": []any{}})
			return
		}
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{"code": code, "message": "private server detail"}})
	}))
	defer server.Close()
	api := controlplane.New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
	defer api.Stop()
	a := &App{opts: Options{UserID: user}, api: api, router: jsonrpc.NewRouter(), clients: session.NewRegistry(nil)}
	a.resourceClient = controlplane.NewResourceClient(api, user)
	a.registerKnowledge()
	wire := newRemoteTestTransport()
	conn := a.Connect(t.Context(), wire, false)
	defer conn.Close()
	p := map[string]any{"serverUrl": server.URL, "userId": user, "id": id, "documentId": doc, "expectedRevision": 7, "etag": `"7"`, "grants": []any{}}
	if reply := wire.call(t, "_monkeyai/kb/permissions/list", p); reply.Error != nil {
		t.Fatal(reply.Error)
	}
	for _, tc := range []struct {
		action       string
		status       int
		code, reason string
	}{
		{"documents/delete", 412, "document_revision_conflict", "document_revision_conflict"},
		{"documents/delete", 403, "kb_write_forbidden", "kb_write_forbidden"},
		{"documents/restudy", 403, "kb_write_forbidden", "kb_write_forbidden"},
		{"documents/delete", 428, "precondition_required", "precondition_required"},
		{"permissions/update", 412, "resource_conflict", "kb_permissions_conflict"},
	} {
		status, code = tc.status, tc.code
		before := requests
		reply := wire.call(t, "_monkeyai/kb/"+tc.action, p)
		if reply.Error == nil {
			t.Fatalf("%s: expected error", tc.action)
		}
		data, _ := reply.Error.Data.(map[string]any)
		if data["reason"] != tc.reason {
			t.Fatalf("%s: %+v", tc.action, reply.Error)
		}
		if requests != before+2 {
			t.Fatal("mutation retried", requests-before)
		}
	}
	p["userId"] = uuid.NewString()
	before := requests
	for _, action := range []string{"permissions/list", "permissions/update", "documents/restudy"} {
		if reply := wire.call(t, "_monkeyai/kb/"+action, p); reply.Error == nil {
			t.Fatal("cross-account accepted", action)
		}
	}
	if requests != before {
		t.Fatal("cross-account reached server")
	}
}

func TestMemberResourcePolicyAccountRoute(t *testing.T) {
	const method = "_monkeyai/resources/member-policy"
	if _, allowed := remoteScope(method, nil); allowed {
		t.Fatal("account policy exposed on execution-device channel")
	}
	for _, status := range []int{200, 206, 302, 404, 405, 401, 403, 500} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			calls := 0
			rules := map[string]any{}
			for _, kind := range []string{"model", "kb", "skill", "expert", "connector", "rule"} {
				rules[kind] = map[string]string{"write": "approval", "share": "deny"}
			}
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls++
				if r.URL.Path == "/login" {
					http.NotFound(w, r)
					return
				}
				if r.Method != "GET" || r.URL.RequestURI() != "/api/v1/settings/member_resource_policy" || r.ContentLength != 0 || r.Header.Get("Authorization") != "Bearer oauth" {
					t.Errorf("unexpected policy request: %s %s", r.Method, r.URL)
				}
				if status == http.StatusFound {
					w.Header().Set("Location", "/login")
				}
				w.WriteHeader(status)
				if status == 200 || status == 206 {
					_ = json.NewEncoder(w).Encode(map[string]any{"value": rules})
				}
			}))
			defer server.Close()
			api := controlplane.New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
			defer api.Stop()
			a := &App{opts: Options{UserID: "me"}, api: api, router: jsonrpc.NewRouter(), clients: session.NewRegistry(nil)}
			a.registerResources()
			wire := newRemoteTestTransport()
			conn := a.Connect(t.Context(), wire, false)
			defer conn.Close()
			for _, scope := range []params{{"serverUrl": "other", "userId": "me"}, {"serverUrl": server.URL, "userId": "other"}} {
				if reply := wire.call(t, method, scope); reply.Error == nil || calls != 0 {
					t.Fatal("stale account reached policy endpoint")
				}
			}
			reply := wire.call(t, method, params{"serverUrl": server.URL + "/", "userId": "me"})
			if calls != 1 {
				t.Fatalf("expected one policy check, got %d", calls)
			}
			switch status {
			case 200:
				var result struct{ Value map[string]map[string]string }
				if reply.Error != nil || json.Unmarshal(reply.Result, &result) != nil || len(result.Value) != 6 || result.Value["rule"]["write"] != "approval" || result.Value["model"]["share"] != "deny" {
					t.Fatalf("lost policy: %s %v", reply.Result, reply.Error)
				}
			case 404, 405:
				if reply.Error != nil || string(reply.Result) != `{"unsupported":true}` {
					t.Fatalf("expected compatibility signal, got %s %v", reply.Result, reply.Error)
				}
			default:
				if reply.Error == nil {
					t.Fatalf("HTTP %d must remain an error", status)
				}
			}
		})
	}
}
