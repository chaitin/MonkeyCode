// [INPUT]: 依赖真实 HTTP 替身、账号知识库客户端和版本冲突。
// [OUTPUT]: 验证分页、只读权限、原 ETag、文档归属、父节点、文件夹输入、仅改标题及16 MiB 正文写入与回执、新版移动删除路由及批量部分失败。
// [POS]: 知识库控制面契约回归，覆盖文档读取遇到重定向时保留原响应状态。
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

func TestKnowledgeOwnershipRevisionAndLearning(t *testing.T) {
	user, id, docID := uuid.NewString(), uuid.NewString(), uuid.NewString()
	owner, ownership := user, "user"
	writes, gets := 0, 0
	conflict, fail := false, false
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer oauth" {
			t.Error("missing account OAuth")
		}
		if r.Method == http.MethodGet {
			gets++
			if r.URL.Path != "/api/v1/kb/"+id {
				t.Errorf("unexpected path %s", r.URL.Path)
			}
			w.Header().Set("ETag", `"7"`)
			_ = json.NewEncoder(w).Encode(map[string]any{"id": id, "name": "资料", "revision": 7, "ownership_type": ownership, "user": map[string]any{"id": owner}})
			return
		}
		writes++
		if fail {
			w.WriteHeader(503)
			return
		}
		if strings.Contains(r.URL.Path, "/documents") {
			if r.URL.Path == "/api/v1/kb/"+id+"/documents/delete" {
				if r.Method != http.MethodPost {
					t.Error("document deletion must use POST")
				}
				_ = json.NewEncoder(w).Encode(map[string]any{"succeeded": []string{docID}, "failed": []any{}})
				return
			}
			if r.URL.Path != "/api/v1/kb/"+id+"/documents" && r.URL.Path != "/api/v1/kb/"+id+"/documents/"+docID {
				t.Error(r.URL.Path)
			}
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body["title"] == "新标题" {
				if r.Method != http.MethodPut || len(body) != 2 || body["expected_revision"] != float64(7) {
					t.Errorf("unexpected rename payload: %#v", body)
				}
				_ = json.NewEncoder(w).Encode(map[string]any{"id": docID, "kb_id": id, "content": strings.Repeat("x", knowledgeJSONMaxBytes+1)})
				return
			}
			if body["content"] != "# 原文\n正文" || body["source_type"] != "text" {
				t.Errorf("changed content: %#v", body)
			}
			w.WriteHeader(202)
			_ = json.NewEncoder(w).Encode(map[string]any{"id": docID, "kb_id": id, "status": "pending"})
			return
		}
		if r.Method != http.MethodPost && r.Header.Get("If-Match") != `"3"` {
			t.Errorf("editor ETag replaced with %q", r.Header.Get("If-Match"))
		}
		if conflict {
			w.WriteHeader(412)
			return
		}
		if r.Method == http.MethodDelete {
			w.WriteHeader(204)
			return
		}
		w.Header().Set("ETag", `"8"`)
		_ = json.NewEncoder(w).Encode(map[string]any{"id": id, "name": "新名", "revision": 8, "ownership_type": ownership, "user": map[string]any{"id": owner}})
	}))
	defer server.Close()
	api := New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
	defer api.Stop()
	client := NewResourceClient(api, user)
	input := map[string]any{"id": id, "etag": `"3"`, "input": map[string]any{"name": "新名", "description": "说明"}}
	if _, err := client.Knowledge(t.Context(), "save", input); err != nil {
		t.Fatal(err)
	}
	conflict = true
	if _, err := client.Knowledge(t.Context(), "save", input); !IsStatus(err, 412) {
		t.Fatal("missing revision conflict", err)
	}
	conflict = false
	if writes != 2 {
		t.Fatal("conflict retried", writes)
	}
	for _, kind := range []string{"user", "system"} {
		ownership, owner = kind, uuid.NewString()
		if _, err := client.Knowledge(t.Context(), "get", map[string]any{"id": id}); err != nil {
			t.Fatal("shared read rejected", err)
		}
		for _, action := range []string{"save", "delete"} {
			if _, err := client.Knowledge(t.Context(), action, input); err == nil {
				t.Fatal("non-owner write accepted")
			}
		}
	}
	if writes != 2 {
		t.Fatal("non-owner reached mutation")
	}
	ownership, owner = "user", user
	doc := map[string]any{"id": id, "input": map[string]any{"title": "说明", "content": "# 原文\n正文", "source_type": "text"}}
	result, err := client.Knowledge(t.Context(), "documents/save", doc)
	if err != nil || result.(map[string]any)["status"] != "pending" {
		t.Fatal(result, err)
	}
	doc["documentId"] = docID
	if _, err := client.Knowledge(t.Context(), "documents/save", doc); err != nil {
		t.Fatal(err)
	}
	rename := map[string]any{"id": id, "input": map[string]any{"title": "新标题", "expected_revision": float64(7)}}
	if _, err := client.Knowledge(t.Context(), "documents/save", rename); err != ErrKnowledgeInput {
		t.Fatal("title alone must not create a document", err)
	}
	rename["documentId"] = docID
	if _, err := client.Knowledge(t.Context(), "documents/save", rename); err != nil {
		t.Fatal("rename failed", err)
	}
	if _, err := client.Knowledge(t.Context(), "documents/delete", doc); err != nil {
		t.Fatal(err)
	}
	fail = true
	before := writes
	if _, err := client.Knowledge(t.Context(), "documents/save", doc); !IsStatus(err, 503) {
		t.Fatal(err)
	}
	if writes != before+1 {
		t.Fatal("unknown mutation was retried")
	}
	before = gets
	delete(input, "etag")
	if _, err := client.Knowledge(t.Context(), "save", input); err == nil || gets != before {
		t.Fatal("missing ETag reached HTTP")
	}
	doc["id"] = "../other"
	if _, err := client.Knowledge(t.Context(), "documents/save", doc); err == nil || gets != before {
		t.Fatal("invalid ID reached HTTP")
	}
}

func TestKnowledgeDocumentRejectsRedirect(t *testing.T) {
	id, doc := uuid.NewString(), uuid.NewString()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/kb/"+id+"/documents/"+doc {
			t.Errorf("unexpected request: %s", r.URL.Path)
			http.NotFound(w, r)
			return
		}
		http.Redirect(w, r, "/moved", http.StatusTemporaryRedirect)
	}))
	defer server.Close()
	api := New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
	defer api.Stop()
	_, err := NewResourceClient(api, uuid.NewString()).Knowledge(t.Context(), "documents/get", map[string]any{"id": id, "documentId": doc})
	if !IsStatus(err, http.StatusTemporaryRedirect) {
		t.Fatalf("expected original redirect status, got %v", err)
	}
}

func TestKnowledgePaginationAndDocumentScope(t *testing.T) {
	id := uuid.NewString()
	bad := false
	requests := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		query := r.URL.Query()
		if query.Get("page") != "2" || query.Get("page_size") != "20" || query.Get("q") != "文档 & #" {
			t.Error(query)
		}
		key := "knowledge_bases"
		if strings.HasSuffix(r.URL.Path, "/documents") {
			key = "items"
			if query.Get("status") != "failed" {
				t.Error(query)
			}
		} else if query.Get("owner") != "shared" {
			t.Error(query)
		}
		items := []any{}
		if bad {
			items = append(items, map[string]any{"id": uuid.NewString(), "kb_id": uuid.NewString()})
		}
		_ = json.NewEncoder(w).Encode(map[string]any{key: items, "page": 2, "page_size": 20, "total_count": 20})
	}))
	defer server.Close()
	api := New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
	defer api.Stop()
	client := NewResourceClient(api, uuid.NewString())
	p := map[string]any{"owner": "shared", "q": "文档 & #", "page": float64(2), "page_size": float64(20)}
	if _, err := client.Knowledge(t.Context(), "list", p); err != nil {
		t.Fatal(err)
	}
	p["id"], p["status"] = id, "failed"
	if _, err := client.Knowledge(t.Context(), "documents/list", p); err != nil {
		t.Fatal(err)
	}
	bad = true
	if _, err := client.Knowledge(t.Context(), "documents/list", p); err == nil {
		t.Fatal("foreign document accepted")
	}
	before := requests
	for _, value := range []float64{0, -1, 1.5, 101} {
		p["page_size"] = value
		if _, err := client.Knowledge(t.Context(), "documents/list", p); err == nil {
			t.Fatal(value)
		}
	}
	if requests != before {
		t.Fatal("invalid pagination reached HTTP")
	}
}

func TestKnowledgeFolderAndParentContract(t *testing.T) {
	parent := uuid.NewString()
	for _, input := range []map[string]any{
		{"title": "文件夹", "node_type": "folder", "content": "", "source_type": "text", "parent_id": parent},
		{"title": "根文件夹", "node_type": "folder", "content": "", "source_type": "text", "parent_id": nil},
		{"title": "子文档", "content": "正文", "source_type": "text", "parent_id": parent},
		{"title": "网址资料", "content": "提取的正文", "source_type": "url"},
	} {
		got, err := knowledgeInput(input, true, "")
		if err != nil || got["parent_id"] != input["parent_id"] || got["node_type"] != input["node_type"] {
			t.Fatalf("directory input not preserved: %#v, %v", got, err)
		}
	}
	for _, input := range []map[string]any{
		{"title": "坏父节点", "content": "正文", "source_type": "text", "parent_id": "../other"},
		{"title": "坏父节点", "content": "正文", "source_type": "text", "parent_id": 1},
		{"title": "坏类型", "node_type": "other", "content": "正文", "source_type": "text"},
		{"title": "文件夹正文", "node_type": "folder", "content": "正文", "source_type": "text"},
		{"title": "文件夹来源", "node_type": "folder", "content": "", "source_type": "file"},
		{"title": "空文档", "node_type": "document", "content": "", "source_type": "text"},
	} {
		if _, err := knowledgeInput(input, true, ""); err == nil {
			t.Fatalf("invalid directory input accepted: %#v", input)
		}
	}
}

func TestKnowledgeMoveAndBatch(t *testing.T) {
	user, kb, doc, parent, prev, next := uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString()
	owned, writes := true, 0
	var path string
	var body map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			owner := user
			if !owned {
				owner = uuid.NewString()
			}
			w.Header().Set("ETag", `"1"`)
			_ = json.NewEncoder(w).Encode(map[string]any{"id": kb, "revision": 1, "ownership_type": "user", "user": map[string]any{"id": owner}})
			return
		}
		writes++
		path = r.URL.Path
		if r.Method != http.MethodPost {
			t.Error(r.Method)
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		if len(body["ids"].([]any)) > 1 {
			_ = json.NewEncoder(w).Encode(map[string]any{"succeeded": []string{doc}, "failed": []any{map[string]any{"id": parent, "reason": "内容不存在"}}})
		} else {
			_ = json.NewEncoder(w).Encode(map[string]any{"succeeded": []string{doc}, "failed": []any{}})
		}
	}))
	defer server.Close()
	api := New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
	defer api.Stop()
	client := NewResourceClient(api, user)
	p := map[string]any{"id": kb, "documentId": doc, "input": map[string]any{"parent_id": parent, "prev_id": prev, "next_id": next}}
	if _, err := client.Knowledge(t.Context(), "documents/move", p); err != nil {
		t.Fatal(err)
	}
	if path != "/api/v1/kb/"+kb+"/documents/move" || body["ids"].([]any)[0] != doc || body["id"] != nil || body["parent_id"] != parent || body["prev_id"] != prev || body["next_id"] != next {
		t.Fatal(path, body)
	}
	p = map[string]any{"id": kb, "input": map[string]any{"action": "delete", "ids": []any{doc, parent}}}
	result, err := client.Knowledge(t.Context(), "documents/batch", p)
	if err != nil {
		t.Fatal(err)
	}
	if path != "/api/v1/kb/"+kb+"/documents/delete" || body["action"] != nil || len(result.(map[string]any)["failed"].([]any)) != 1 {
		t.Fatal(path, result)
	}
	owned = false
	if _, err := client.Knowledge(t.Context(), "documents/batch", p); err == nil || writes != 2 {
		t.Fatal("non-owner mutation", writes, err)
	}
	for _, input := range []map[string]any{
		{"action": "move", "ids": []any{doc}},
		{"action": "delete", "ids": []any{}},
		{"action": "delete", "ids": []any{doc, doc}},
		{"action": "delete", "ids": []any{"../escape"}},
		{"action": "restudy", "ids": []any{doc}},
		{"action": "move", "ids": []any{doc}, "parent_id": 123},
		{"action": "move", "ids": []any{doc}, "parent_id": nil, "extra": true},
	} {
		if _, err := knowledgeOperationInput(input, true); err == nil {
			t.Fatal(input)
		}
	}
	if _, err := knowledgeOperationInput(map[string]any{"parent_id": nil}, false); err != nil {
		t.Fatal(err)
	}
	if _, err := knowledgeOperationInput(map[string]any{"parent_id": nil, "next_id": "../escape"}, false); err == nil {
		t.Fatal("invalid sibling accepted")
	}
	ids := make([]any, 201)
	for i := range ids {
		ids[i] = uuid.NewString()
	}
	if _, err := knowledgeOperationInput(map[string]any{"action": "delete", "ids": ids}, true); err == nil {
		t.Fatal("batch limit not enforced")
	}
}

func TestKnowledgeDocumentContentBudget(t *testing.T) {
	user, id, docID := uuid.NewString(), uuid.NewString(), uuid.NewString()
	content := strings.Repeat("é", (16<<20)/2)
	input := map[string]any{"title": "长文", "content": content, "size_bytes": float64(len(content)), "source_type": "text"}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/v1/kb/"+id {
			w.Header().Set("ETag", `"1"`)
			_ = json.NewEncoder(w).Encode(map[string]any{"id": id, "revision": 1, "ownership_type": "user", "user": map[string]string{"id": user}})
			return
		}
		var received map[string]any
		if err := json.NewDecoder(r.Body).Decode(&received); err != nil || received["content"] != content {
			t.Error("document body truncated", err)
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"id": docID, "kb_id": id, "content": content})
	}))
	defer server.Close()
	api := New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
	defer api.Stop()
	client := NewResourceClient(api, user)
	for _, target := range []string{"", docID} {
		result, err := client.Knowledge(t.Context(), "documents/save", map[string]any{"id": id, "documentId": target, "input": input})
		if err != nil || result.(map[string]any)["content"] != content {
			t.Fatal("16 MiB document write or response failed", target, err)
		}
	}
	for _, invalid := range []string{content + "x", "before\x00after", "\xff"} {
		input["content"] = invalid
		if _, err := knowledgeInput(input, true, docID); err != ErrKnowledgeInput {
			t.Fatal("invalid content accepted")
		}
	}
	input["content"] = "ok"
	input["size_bytes"] = float64(len(content) + 1)
	if _, err := knowledgeInput(input, true, docID); err != ErrKnowledgeInput {
		t.Fatal("oversized declared size accepted")
	}
}
