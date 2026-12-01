package app

import (
	"bytes"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/jackc/pgx/v5/pgxpool"
)

type reviewCall func(method, path, actor string, input any, match string, want int) resource.Object

func testReviewInteractions(t *testing.T, call reviewCall, decide func(string, string), users map[string]string, zipData []byte, pool *pgxpool.Pool, router http.Handler, setPolicy func(string)) {
	share := func(method string, targets []resource.ShareResource, recipients []string, want int) resource.Object {
		return call(method, "/resources/shares", "author", resource.Object{"resources": targets, "user_ids": recipients}, "", want)
	}
	create := func(kind, path string, input any) resource.ShareResource {
		r := call("POST", path, "author", input, "", 202)
		decide(r.String("approval_id"), "approved")
		return resource.ShareResource{Type: kind, ID: r.String("resource_id")}
	}
	rule := func(name string) resource.ShareResource {
		return create("rule", "/rules", resource.Object{"name": name, "content": "original"})
	}
	etag := func(path string) string {
		return fmt.Sprintf("\"%d\"", call("GET", path, "author", nil, "", 200).Int("revision"))
	}
	grant := func(t *testing.T, id, who string, want bool) {
		t.Helper()
		var has bool
		if e := pool.QueryRow(t.Context(), "SELECT EXISTS(SELECT FROM resource_access_grants WHERE resource_id=$1 AND user_id=$2)", id, who).Scan(&has); e != nil || has != want {
			t.Fatalf("授权不符: %s %s %v %v", id, who, has, e)
		}
	}
	state := func(id string) string { return call("GET", "/approvals/"+id, "author", nil, "", 200).String("status") }
	t.Run("送审或拒绝连接器变更不撤销正式凭证", func(t *testing.T) {
		c := create("connector", "/connectors", resource.Object{"name": "正式连接", "url": "https://example.com/mcp", "authorization_mode": "independent", "authorization_method": "http_header"})
		p := "/connectors/" + c.ID
		var cred string
		if err := pool.QueryRow(t.Context(), "INSERT INTO connector_credentials(connector_id,user_id,config_revision) SELECT id,$2,config_revision FROM connectors WHERE id=$1 RETURNING id", c.ID, users["other"]).Scan(&cred); err != nil {
			t.Fatal(err)
		}
		revoked := func(want bool) {
			t.Helper()
			var got bool
			if e := pool.QueryRow(t.Context(), "SELECT revoked_at IS NOT NULL FROM connector_credentials WHERE id=$1", cred).Scan(&got); e != nil || got != want {
				t.Fatalf("凭证撤销状态 %v，预期 %v：%v", got, want, e)
			}
		}
		submit := func() string {
			return call("PUT", p, "author", resource.Object{"name": "正式连接", "authorization_mode": "none", "skip_tls_verify": true}, etag(p), 202).String("approval_id")
		}
		r := submit()
		revoked(false)
		summary := call("GET", "/approvals/"+r, "author", nil, "", 200)["summary"].(map[string]any)
		if summary["revokes_credentials"] != true || summary["skip_tls_verify"] != true {
			t.Fatal(summary)
		}
		decide(r, "rejected")
		revoked(false)
		decide(submit(), "approved")
		revoked(true)
	})
	t.Run("禁止扩权不回滚同批降权", func(t *testing.T) {
		for _, full := range []bool{false, true} {
			setPolicy("approval")
			kb := create("kb", "/kb", resource.Object{"name": "混合授权"})
			a, b := users["other"], users["reviewer"]
			expand := resource.Object{"resources": []resource.ShareResource{kb}, "user_ids": []string{a}, "access_level": "read_write"}
			decide(call("POST", "/resources/shares", "author", expand, "", 202).String("approval_id"), "approved")
			setPolicy("deny")
			var out resource.Object
			if full {
				out = call("PUT", "/kb/permissions/update", "author", resource.Object{"kb_id": kb.ID, "grants": []resource.Object{{"user_id": a, "access_level": "read_only"}, {"user_id": b, "access_level": "read_only"}}}, etag("/kb/"+kb.ID), 200)
			} else {
				expand["user_ids"] = []string{a, b}
				expand["access_level"] = "read_only"
				out = call("POST", "/resources/shares", "author", expand, "", 200)
			}
			statuses := map[string]any{}
			for _, x := range out["results"].([]any) {
				v := x.(map[string]any)
				statuses[v["subject_id"].(string)] = v["status"]
			}
			if statuses[a] != "effective" || statuses[b] != "denied" {
				t.Fatal(out)
			}
			grant(t, kb.ID, b, false)
			var level string
			if e := pool.QueryRow(t.Context(), "SELECT access_level FROM resource_access_grants WHERE resource_id=$1 AND user_id=$2", kb.ID, a).Scan(&level); e != nil || level != "read_only" {
				t.Fatal(level, e)
			}
		}
		setPolicy("approval")
	})
	t.Run("批准旧只读申请不得降低已有写权限", func(t *testing.T) {
		k := create("kb", "/kb", resource.Object{"name": "批准顺序"})
		input := resource.Object{"resources": []resource.ShareResource{k}, "user_ids": []string{users["other"]}, "access_level": "read_write"}
		w := call("POST", "/resources/shares", "author", input, "", 202)
		delete(input, "access_level")
		r := call("POST", "/resources/shares", "author", input, "", 202)
		decide(w.String("approval_id"), "approved")
		decide(r.String("approval_id"), "approved")
		var level string
		if e := pool.QueryRow(t.Context(), "SELECT access_level FROM resource_access_grants WHERE resource_id=$1 AND user_id=$2", k.ID, users["other"]).Scan(&level); e != nil || level != "read_write" {
			t.Fatal(level, e)
		}
	})
	t.Run("连续修改技能草稿", func(t *testing.T) {
		item := create("skill", "/skills", zipData)
		p := "/skills/" + item.ID
		tag := etag(p)
		a := call("PUT", p, "author", resource.Object{"name": "draft-a", "description": "first", "content": "A"}, tag, 202)
		b := call("PUT", p, "author", resource.Object{"name": "draft-b", "description": "second", "content": "B"}, tag, 202)
		if a["approval_id"] != b["approval_id"] {
			t.Fatal(a, b)
		}
		call("PUT", p, "author", resource.Object{"description": "third"}, tag, 202)
		if m := call("GET", p+"/manifest", "author", nil, "", 200); m["content"] == "B" || m["draft"].(map[string]any)["content"] != "B" {
			t.Fatal("正式正文和作者最近一次编辑未隔离", m)
		}
		decide(a.String("approval_id"), "approved")
		if m := call("GET", p+"/manifest", "author", nil, "", 200); m["content"] != "B" || m["name"] != "draft-b" || m["description"] != "third" || m["draft"] != nil {
			t.Fatal(m)
		}
	})
	t.Run("知识库清空替代所有分享入口", func(t *testing.T) {
		item := create("kb", "/kb", resource.Object{"name": "目标知识库"})
		p := "/kb/" + item.ID
		one := share("POST", []resource.ShareResource{item}, []string{users["other"]}, 202)
		call("PUT", "/kb/permissions/update", "author", resource.Object{"kb_id": item.ID, "grants": []any{}}, etag(p), 200)
		if state(one.String("approval_id")) != "rejected" {
			t.Fatal("旧申请未关闭")
		}
		grant(t, item.ID, users["other"], false)
	})
	t.Run("按资源和接收人撤回", func(t *testing.T) {
		r1, r2 := rule("部分撤回1"), rule("部分撤回2")
		a := share("POST", []resource.ShareResource{r1, r2}, []string{users["other"], users["reviewer"]}, 202)
		share("DELETE", []resource.ShareResource{r1}, []string{users["other"]}, 204)
		if state(a.String("approval_id")) != "pending" {
			t.Fatal("其他接收人申请被关闭")
		}
		decide(a.String("approval_id"), "approved")
		grant(t, r1.ID, users["other"], false)
		grant(t, r1.ID, users["reviewer"], true)
		grant(t, r2.ID, users["other"], true)
		grant(t, r2.ID, users["reviewer"], true)
	})
	t.Run("知识库混合分享立即降权只送审新增目标", func(t *testing.T) {
		book := create("kb", "/kb", resource.Object{"name": "混合分享"})
		send := func(level string, ids ...string) resource.Object {
			return call("POST", "/resources/shares", "author", resource.Object{"resources": []resource.ShareResource{book}, "user_ids": ids, "access_level": level}, "", 202)
		}
		getLevel := func(id string) string {
			t.Helper()
			var level string
			if e := pool.QueryRow(t.Context(), "SELECT access_level FROM resource_access_grants WHERE resource_type='kb' AND resource_id=$1 AND user_id=$2", book.ID, id).Scan(&level); e != nil {
				t.Fatal(e)
			}
			return level
		}
		a, b := users["other"], users["reviewer"]
		first := send("read_write", a)
		decide(first.String("approval_id"), "approved")
		mix := send("read_only", a, b)
		if getLevel(a) != "read_only" {
			t.Fatal("降权不应等待审核")
		}
		grant(t, book.ID, b, false)
		request := call("GET", "/approvals/"+mix.String("approval_id"), "author", nil, "", 200)
		items := request["summary"].(map[string]any)["items"].([]any)
		if len(items) != 1 || items[0].(map[string]any)["subject_id"] != b {
			t.Fatal(request)
		}
		decide(mix.String("approval_id"), "approved")
		if getLevel(b) != "read_only" {
			t.Fatal("审批授予的权限有误")
		}
	})
	t.Run("分享先批准不阻塞内容批准", func(t *testing.T) {
		r := rule("相互独立")
		p := "/rules/" + r.ID
		tag := etag(p)
		write := call("PUT", p, "author", resource.Object{"name": "相互独立", "content": "updated"}, tag, 202)
		s := share("POST", []resource.ShareResource{r}, []string{users["other"]}, 202)
		decide(s.String("approval_id"), "approved")
		grant(t, r.ID, users["other"], true)
		call("PUT", p, "author", resource.Object{"name": "stale", "content": "stale"}, tag, 412)
		decide(write.String("approval_id"), "approved")
		if out := call("GET", p, "author", nil, "", 200); out["content"] != "updated" {
			t.Fatal(out)
		}
	})
	t.Run("删除资源不保留草稿或待办", func(t *testing.T) {
		r := rule("删除草稿")
		p := "/rules/" + r.ID
		tag := etag(p)
		w := call("PUT", p, "author", resource.Object{"name": "被删除", "content": "不应发布"}, tag, 202)
		s := share("POST", []resource.ShareResource{r}, []string{users["other"]}, 202)
		call("DELETE", p, "author", nil, tag, 204)
		if state(w.String("approval_id")) != "rejected" || state(s.String("approval_id")) != "rejected" {
			t.Fatal("待办未关闭")
		}
		for _, raw := range call("GET", "/resources/mine?resource_type=rule&page_size=100", "author", nil, "", 200)["items"].([]any) {
			if raw.(map[string]any)["id"] == r.ID {
				t.Fatal("删除后草稿仍可见")
			}
		}
	})
	t.Run("连接器首版图标", func(t *testing.T) {
		r := call("POST", "/connectors", "author", resource.Object{"name": "草稿图标", "url": "https://example.com/connector", "authorization_mode": "none"}, "", 202)
		p := "/member/connectors/" + r.String("resource_id") + "/icon"
		var img bytes.Buffer
		if e := png.Encode(&img, image.NewRGBA(image.Rect(0, 0, 2, 2))); e != nil {
			t.Fatal(e)
		}
		upload := func(actor string, want int) resource.Object {
			t.Helper()
			var b bytes.Buffer
			w := multipart.NewWriter(&b)
			part, e := w.CreateFormFile("icon", "img.png")
			if e != nil {
				t.Fatal(e)
			}
			if _, e = part.Write(img.Bytes()); e != nil {
				t.Fatal(e)
			}
			if e = w.Close(); e != nil {
				t.Fatal(e)
			}
			req := httptest.NewRequest("PUT", p, &b)
			req.Header.Set("Authorization", "Bearer "+actor)
			req.Header.Set("Content-Type", w.FormDataContentType())
			resp := httptest.NewRecorder()
			router.ServeHTTP(resp, req)
			if resp.Code != want {
				t.Fatalf("上传: %d %s", resp.Code, resp.Body.String())
			}
			var o resource.Object
			if e = json.Unmarshal(resp.Body.Bytes(), &o); e != nil {
				t.Fatal(e)
			}
			return o
		}
		upload("other", 404)
		if got := upload("author", 202); got["approval_id"] != r["approval_id"] {
			t.Fatal(got)
		}
		decide(r.String("approval_id"), "rejected")
		again := upload("author", 202)
		if again["has_effective_content"] != false || again["approval_id"] == r["approval_id"] {
			t.Fatal(again)
		}
		decide(again.String("approval_id"), "approved")
		req := httptest.NewRequest("GET", p, nil)
		req.Header.Set("Authorization", "Bearer author")
		resp := httptest.NewRecorder()
		router.ServeHTTP(resp, req)
		if resp.Code != 200 || !bytes.Equal(img.Bytes(), resp.Body.Bytes()) {
			t.Fatalf("正式图标错误：%d", resp.Code)
		}
		second := call("POST", "/connectors", "author", resource.Object{"name": "策略切换图标", "url": "https://example.com/second", "authorization_mode": "none"}, "", 202)
		p = "/member/connectors/" + second.String("resource_id") + "/icon"
		setPolicy("allow")
		defer setPolicy("approval")
		upload("author", 200)
		if state(second.String("approval_id")) == "pending" {
			t.Fatal("直接保存后仍有旧待办")
		}
	})
}
