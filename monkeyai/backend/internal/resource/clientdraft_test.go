package resource

import (
	"encoding/json"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/httpapi"
)

func TestClientDraftCatalog(t *testing.T) {
	drafts := ClientDrafts{"a": {"id": "a", "name": "草稿", "description": "Demo", "tag_ids": []string{"T"}, "action": "create", "status": "pending", "content": "secret"}, "c": {"id": "c", "action": "update", "name": "新标题", "status": "pending"}}
	ids := drafts.CreateIDs(CatalogFilter{Owner: "mine", Query: "demo"}, []string{"T"})
	if !slices.Equal(ids, []string{"a"}) || len(drafts.CreateIDs(CatalogFilter{Owner: "shared"}, nil)) != 0 || len(drafts.CreateIDs(CatalogFilter{}, []string{"other"})) != 0 {
		t.Fatal(ids)
	}
	rows := drafts.Merge([]Object{{"id": "c", "name": "正式", "content": "A"}, {"id": "b"}}, ids)
	Stable(rows)
	if len(rows) != 3 || rows[2].String("name") != "正式" || rows[2].String("pending_action") != "update" || rows[2].String("content") != "A" || rows[1]["review_status"] != nil {
		t.Fatal(rows)
	}
	first := PageSlice(rows, 1, 1)[0]
	if first.String("id") != "a" || first["available"] != false || first["has_effective_content"] != false || first["content"] != nil || first["draft"] != nil {
		t.Fatal(first)
	}
	get := func(d ClientDrafts, tag string) (int, string) {
		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", "/skills", nil)
		r.Header.Set("If-None-Match", tag)
		if err := httpapi.CachedJSON(w, r, map[string]any{"skills": d.Merge([]Object{{"id": "c"}}, nil)}); err != nil {
			t.Fatal(err)
		}
		return w.Code, w.Header().Get("ETag")
	}
	_, etag := get(drafts, "")
	if status, _ := get(drafts, etag); status != 304 {
		t.Fatal(status)
	}
	if status, next := get(nil, etag); status != 200 || next == etag {
		t.Fatal("审批后不应命中待审缓存")
	}
}

func TestClientEditDraftOverlay(t *testing.T) {
	d := EditDraft{Action: "update", Status: "rejected", Reason: "请修改", Payload: Object{"content": "B", "description": "", "tag_ids": []string{}, "oauth_client_secret": "", "api_key": "hidden", "_avatar_key": "private-object", "url": "https://example.test/mcp?token=hidden", "oauth_config": Object{"scopes": "one two", "client_id": "public", "secret": "hidden"}}}
	live := Object{"content": "A", "description": "以前", "tags": []Object{{"id": "old"}}, "oauth_client_secret_configured": true}
	edit := d.Attach(live, []string{"content", "description", "tag_ids", "api_key", "oauth_client_secret", "oauth_config", "url"})
	b, err := json.Marshal(edit)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(b), "hidden") || strings.Contains(string(b), "private-object") || edit["url"] != nil || edit["url_redacted"] != true || edit["api_key_configured"] != true || edit["oauth_client_secret_configured"] != false {
		t.Fatal(string(b))
	}
	if edit["content"] != "B" || edit["description"] != "" || len(Strings(edit["tag_ids"])) != 0 || live["content"] != "A" || live["pending_action"] != nil || live["reason"] != "请修改" {
		t.Fatal(live)
	}
}
