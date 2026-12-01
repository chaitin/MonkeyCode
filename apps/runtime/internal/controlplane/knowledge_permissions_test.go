// [INPUT]: 依赖真实 HTTP 替身、有效权限和版本化授权/文档接口。
// [OUTPUT]: 验证内容写入与整库管理隔离、首版草稿无版本授权快照、撤权及失败不重放。
// [POS]: 新服务端知识库权限契约回归；旧服务端兼容由 knowledge_test.go 覆盖。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
)

func TestKnowledgeUnpublishedPermissionSnapshot(t *testing.T) {
	grants := []any{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"grants": grants, "pending_shares": []any{}})
	}))
	defer server.Close()
	api := New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
	defer api.Stop()
	client := NewResourceClient(api, uuid.NewString())
	params := map[string]any{"id": uuid.NewString()}
	result, err := client.Knowledge(t.Context(), "permissions/list", params)
	if err != nil || result.(map[string]any)["etag"] != nil {
		t.Fatal(result, err)
	}
	grants = []any{map[string]any{"user_id": uuid.NewString(), "access_level": "read_only"}}
	if _, err := client.Knowledge(t.Context(), "permissions/list", params); err == nil {
		t.Fatal("active grants require a published revision")
	}
}

func TestKnowledgeContentPermissionsAndVersions(t *testing.T) {
	id, doc, actor, owner := uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString()
	permissions := map[string]any{"can_read": true, "can_write_content": true, "can_manage_permissions": false, "can_manage_knowledge_base": false, "can_delete_knowledge_base": false}
	var permissionValue any = permissions
	ownership, status, writes := "user", http.StatusOK, 0
	var requestPath, requestMethod, ifMatch string
	var body map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			w.Header().Set("ETag", `"99"`)
			_ = json.NewEncoder(w).Encode(map[string]any{"id": id, "revision": 99, "enabled": true, "ownership_type": ownership, "user": map[string]any{"id": owner}, "permissions": permissionValue})
			return
		}
		writes++
		requestPath, requestMethod, ifMatch = r.URL.Path, r.Method, r.Header.Get("If-Match")
		body = nil
		if r.Body != nil && r.Method != http.MethodDelete {
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Error(err)
			}
		}
		w.WriteHeader(status)
		if status != http.StatusOK {
			return
		}
		if _, operation := body["ids"]; operation {
			_ = json.NewEncoder(w).Encode(map[string]any{"succeeded": []string{doc}, "failed": []any{}})
		} else {
			_ = json.NewEncoder(w).Encode(map[string]any{"id": doc, "kb_id": id, "revision": 8})
		}
	}))
	defer server.Close()
	api := New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
	defer api.Stop()
	client := NewResourceClient(api, actor)
	for _, kind := range []string{"user", "system"} {
		ownership = kind
		for _, action := range []string{"save", "move", "batch", "delete", "restudy"} {
			p := map[string]any{"id": id, "documentId": doc}
			switch action {
			case "save":
				p["input"] = map[string]any{"title": "shared", "content": "original draft", "source_type": "text", "expected_revision": float64(7)}
			case "move":
				p["input"] = map[string]any{"parent_id": nil, "expected_revision": float64(7)}
			case "batch":
				delete(p, "documentId")
				p["input"] = map[string]any{"action": "delete", "ids": []any{doc}, "expected_revisions": map[string]any{doc: float64(7)}}
			case "delete":
				p["expectedRevision"] = float64(7)
			}
			if _, err := client.Knowledge(t.Context(), "documents/"+action, p); err != nil {
				t.Fatalf("%s %s: %v", kind, action, err)
			}
			switch action {
			case "save":
				if body["expected_revision"] != float64(7) {
					t.Fatal("original revision replaced", body)
				}
			case "batch", "move", "delete":
				if body["expected_revisions"].(map[string]any)[doc] != float64(7) {
					t.Fatal(body)
				}
				if ifMatch != "" || requestMethod != http.MethodPost || body["expected_revision"] != nil {
					t.Fatal(ifMatch, requestMethod)
				}
			case "restudy":
				if requestPath != "/api/v1/kb/documents/restudy" || body["kb_id"] != id || body["ids"].([]any)[0] != doc || body["document_id"] != nil {
					t.Fatal(requestPath, body)
				}
			}
		}
	}
	before := writes
	for _, action := range []string{"save", "delete", "permissions/update"} {
		_, err := client.Knowledge(t.Context(), action, map[string]any{"id": id, "etag": `"7"`, "input": map[string]any{"name": "rename"}, "grants": []any{}})
		if err == nil || err.Error() != "kb_write_forbidden" {
			t.Fatalf("editor managed base: %s %v", action, err)
		}
	}
	if writes != before {
		t.Fatal("editor reached management mutation")
	}
	owner, ownership = actor, "user"
	p := map[string]any{"id": id, "documentId": doc, "expectedRevision": float64(7)}
	permissions["can_write_content"] = false
	for _, value := range []any{permissions, nil, "invalid"} {
		permissionValue = value
		if _, err := client.Knowledge(t.Context(), "documents/delete", p); err == nil {
			t.Fatal("explicit denial fell back to owner")
		}
	}
	if writes != before {
		t.Fatal("denied content mutation reached server")
	}
	permissionValue = permissions
	permissions["can_write_content"] = true
	for _, code := range []int{403, 412, 428, 503} {
		status = code
		if _, err := client.Knowledge(t.Context(), "documents/delete", p); !IsStatus(err, code) {
			t.Fatal("lost conflict or revocation", err)
		}
		before++
		if writes != before {
			t.Fatal("failed write retried")
		}
	}
}

func TestKnowledgePermissionSnapshotAndValidation(t *testing.T) {
	id, actor, recipient := uuid.NewString(), uuid.NewString(), uuid.NewString()
	writes, conflict := 0, false
	var sent []any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("ETag", `"9"`)
		if r.URL.Path == "/api/v1/kb/"+id {
			_ = json.NewEncoder(w).Encode(map[string]any{"id": id, "revision": 9, "permissions": map[string]any{"can_manage_permissions": true}})
			return
		}
		if r.Method == http.MethodGet {
			if r.URL.Path != "/api/v1/kb/permissions/list" || r.URL.Query().Get("kb_id") != id {
				t.Error(r.URL)
			}
		} else {
			writes++
			if r.Method != http.MethodPut || r.URL.Path != "/api/v1/kb/permissions/update" || r.Header.Get("If-Match") != `"7"` {
				t.Error("original ETag lost", r.Method, r.URL, r.Header)
			}
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body["kb_id"] != id {
				t.Error(body)
			}
			sent = body["grants"].([]any)
			if conflict {
				w.WriteHeader(412)
				return
			}
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"revision": 9, "grants": []any{map[string]any{"user_id": recipient, "access_level": "read_write"}}})
	}))
	defer server.Close()
	api := New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
	defer api.Stop()
	client := NewResourceClient(api, actor)
	result, err := client.Knowledge(t.Context(), "permissions/list", map[string]any{"id": id})
	if err != nil || result.(map[string]any)["etag"] != `"9"` {
		t.Fatal(result, err)
	}
	p := map[string]any{"id": id, "etag": `"7"`, "grants": []any{map[string]any{"user_id": recipient, "access_level": "read_write"}}}
	if _, err := client.Knowledge(t.Context(), "permissions/update", p); err != nil {
		t.Fatal(err)
	}
	if sent[0].(map[string]any)["access_level"] != "read_write" {
		t.Fatal(sent)
	}
	p["grants"] = []any{}
	if _, err := client.Knowledge(t.Context(), "permissions/update", p); err != nil || sent == nil || len(sent) != 0 {
		t.Fatal("clear must send explicit empty array", sent, err)
	}
	conflict = true
	if _, err := client.Knowledge(t.Context(), "permissions/update", p); !IsStatus(err, 412) || writes != 3 {
		t.Fatal("conflict retried", writes, err)
	}
	for _, grants := range []any{nil, []any{nil}, []any{map[string]any{"user_id": recipient, "access_level": "admin"}}, []any{map[string]any{"user_id": recipient, "group_id": recipient, "access_level": "read_only"}}, []any{map[string]any{"user_id": recipient, "access_level": "read_only"}, map[string]any{"user_id": strings.ToUpper(recipient), "access_level": "read_write"}}} {
		p["grants"] = grants
		if _, err := client.Knowledge(t.Context(), "permissions/update", p); err == nil {
			t.Fatal("invalid grants accepted", grants)
		}
	}
	if writes != 3 {
		t.Fatal("invalid grants reached HTTP mutation")
	}
	if _, err := knowledgeGrants([]any{map[string]any{"all_users": true, "access_level": "read_only"}}); err != nil {
		t.Fatal("historical all-users grant cannot be preserved", err)
	}
}

func TestKnowledgeExpectedRevisionInput(t *testing.T) {
	id := uuid.NewString()
	for _, bad := range []any{nil, "7", float64(0), float64(-1), 1.5} {
		if _, err := knowledgeInput(map[string]any{"title": "a", "content": "b", "source_type": "text", "expected_revision": bad}, true, ""); err == nil {
			t.Fatal("invalid revision accepted", bad)
		}
		if _, err := knowledgeOperationInput(map[string]any{"parent_id": nil, "expected_revision": bad}, false); err == nil {
			t.Fatal("invalid move revision accepted", bad)
		}
	}
	for _, revisions := range []any{nil, map[string]any{}, map[string]any{uuid.NewString(): float64(7)}, map[string]any{id: "7"}} {
		if _, err := knowledgeOperationInput(map[string]any{"action": "delete", "ids": []any{id}, "expected_revisions": revisions}, true); err == nil {
			t.Fatal("invalid batch revisions accepted", revisions)
		}
	}
}
