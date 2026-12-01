package app

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/agentconfig"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/expert"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/kb"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/mcp"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/memberpolicy"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/model"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/rule"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/setting"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/skill"
	"github.com/go-chi/chi/v5"
	"io"
	"maps"
	"mime/multipart"
	"net/http/httptest"
	"strings"
	"testing"
)

type reviewBlobs map[string][]byte

func (s reviewBlobs) Put(_ context.Context, k string, b []byte, _ string) error {
	s[k] = bytes.Clone(b)
	return nil
}
func (s reviewBlobs) Get(_ context.Context, k string) (io.ReadCloser, error) {
	b, ok := s[k]
	if !ok {
		return nil, fmt.Errorf("缺少文件")
	}
	return io.NopCloser(bytes.NewReader(b)), nil
}
func (s reviewBlobs) Delete(_ context.Context, k string) error { delete(s, k); return nil }
func (s reviewBlobs) Ping(context.Context) error               { return nil }

func TestMemberReviewLifecycle(t *testing.T) {
	ctx := t.Context()
	pool := designAppDatabase(t)
	store := resource.NewStore(pool)
	blobs := reviewBlobs{}
	repo := model.NewPostgres(pool)
	models := model.NewService(repo)
	rules := rule.NewService(store)
	skills := skill.NewService(store, blobs)
	avatars := &draftAvatarStorage{reviewBlobs: blobs}
	experts := expert.NewService(store).WithStorage(avatars)
	books := kb.NewService(store, models).WithStorage(avatars)
	m := mcp.NewService(store, "").WithStorage(blobs)
	ids := identity.NewService(pool, nil, "")
	client := chi.NewRouter()
	client.Use(ids.RequireAgent)
	admin := chi.NewRouter()
	admin.Use(ids.RequireAdmin)
	root := chi.NewRouter()
	root.Mount("/member", client)
	root.Mount("/admin", admin)
	models.RegisterAgent(client)
	rules.RegisterAgent(client)
	skills.RegisterAgent(client)
	experts.RegisterAgent(client)
	books.RegisterAgent(client)
	m.RegisterAgent(client)
	agentconfig.NewResources(store, m, skills).RegisterAgent(client)
	kinds := map[string]resource.Shareable{"model": repo, "rule": rules, "kb": books.CRUD, "expert": experts.CRUD, "connector": m.Connectors, "skill": skills.CRUD}
	store.RegisterSharing(client, kinds)
	sharePublisher := resource.SharePublisher(kinds)
	pub := map[string]resource.Publish{"model": models.PublishDraft, "rule": rules.PublishDraft, "skill": skills.CRUD.PublishDraft, "expert": experts.CRUD.PublishDraft, "kb": books.CRUD.PublishDraft, "connector": m.Connectors.PublishDraft, "share": sharePublisher, "permissions": sharePublisher}
	store.RegisterReviews(admin, client, pub)
	users := map[string]string{}
	for _, name := range []string{"author", "other", "reviewer"} {
		id := resource.ID()
		users[name] = id
		role := "user"
		if name == "reviewer" {
			role = "admin"
		}
		if _, e := pool.Exec(ctx, "INSERT INTO users(id,name,email,role) VALUES($1,$2,$3,$4)", id, name, name+"@example.com", role); e != nil {
			t.Fatal(e)
		}
		hash := fmt.Sprintf("%x", sha256.Sum256([]byte(name)))
		if _, e := pool.Exec(ctx, "INSERT INTO oauth_tokens(user_id,client_id,access_token_hash,refresh_token_hash,access_expires_at,refresh_expires_at) VALUES($1,'test',$2,$3,now()+interval '1h',now()+interval '2h')", id, hash, name); e != nil {
			t.Fatal(e)
		}
	}
	policy := memberpolicy.Default()
	settings := setting.NewService(setting.NewPostgres(pool))
	set := func(mode string) {
		for _, k := range memberpolicy.Kinds {
			policy[k] = memberpolicy.Modes{Write: mode, Share: mode}
		}
		b, _ := json.Marshal(policy)
		if _, e := settings.Put(ctx, memberpolicy.Key, b, 1, users["reviewer"]); e != nil {
			t.Fatal(e)
		}
	}
	t.Run("客户端只读查询当前账号策略", func(t *testing.T) {
		const path = "/member/settings/member_resource_policy"
		request := func(method, token string, status int) *httptest.ResponseRecorder {
			t.Helper()
			r := httptest.NewRequest(method, path+"?user_id="+users["reviewer"], nil)
			if token != "" {
				r.Header.Set("Authorization", "Bearer "+token)
			}
			w := httptest.NewRecorder()
			root.ServeHTTP(w, r)
			if w.Code != status {
				t.Fatalf("%s: %d, 期望 %d: %s", method, w.Code, status, w.Body.String())
			}
			return w
		}
		check := func(token string, want memberpolicy.Policy) {
			t.Helper()
			w := request("GET", token, 200)
			var got struct{ Value memberpolicy.Policy }
			if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil || !maps.Equal(got.Value, want) {
				t.Fatalf("策略不符: %s, %v", w.Body.String(), err)
			}
			if !strings.Contains(w.Header().Get("Cache-Control"), "no-store") {
				t.Fatal("不应缓存账号策略")
			}
		}
		request("GET", "", 401)
		request("PATCH", "author", 405)
		check("author", memberpolicy.Default())
		mode := memberpolicy.Default()
		mode["model"] = memberpolicy.Modes{Write: "approval", Share: "deny"}
		b, err := json.Marshal(mode)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = settings.Put(ctx, memberpolicy.Key, b, 1, users["reviewer"]); err != nil {
			t.Fatal(err)
		}
		check("author", mode)
		check("reviewer", mode)
	})
	set("approval")
	t.Run("两位管理员修改不同策略互不覆盖", func(t *testing.T) {
		repo := setting.NewPostgres(pool)
		ctx := t.Context()
		errs := make(chan error, 2)
		ready := make(chan struct{})
		for kind, mode := range map[string]string{"model": "deny", "kb": "allow"} {
			go func() {
				<-ready
				_, err := repo.PatchMemberPolicy(ctx, kind, "share", mode, users["reviewer"])
				errs <- err
			}()
		}
		close(ready)
		for range 2 {
			if err := <-errs; err != nil {
				t.Fatal(err)
			}
		}
		r, e := settings.Get(ctx, memberpolicy.Key)
		if e != nil {
			t.Fatal(e)
		}
		p, e := memberpolicy.Parse(r.Value)
		if e != nil || p["model"].Share != "deny" || p["kb"].Share != "allow" || p["rule"].Share != "approval" {
			t.Fatal(p, e)
		}
		set("approval")
	})
	call := func(method, path, actor string, input any, match string, want int) resource.Object {
		t.Helper()
		b, _ := json.Marshal(input)
		mime := "application/json"
		if pkg, ok := input.([]byte); ok {
			var form bytes.Buffer
			mw := multipart.NewWriter(&form)
			f, _ := mw.CreateFormFile("package", "demo.zip")
			f.Write(pkg)
			mw.Close()
			b = form.Bytes()
			mime = mw.FormDataContentType()
		}
		req := httptest.NewRequest(method, "/member"+path, bytes.NewReader(b))
		req.Header.Set("Authorization", "Bearer "+actor)
		req.Header.Set("Content-Type", mime)
		req.Header.Set("If-Match", match)
		w := httptest.NewRecorder()
		root.ServeHTTP(w, req)
		if w.Code != want {
			t.Fatalf("%s %s: %d (want %d): %s", method, path, w.Code, want, w.Body.String())
		}
		o := resource.Object{}
		if w.Body.Len() > 0 {
			if e := json.Unmarshal(w.Body.Bytes(), &o); e != nil {
				t.Fatal(e)
			}
		}
		return o
	}
	decide := func(id, status string) {
		t.Helper()
		if _, e := store.Decide(ctx, users["reviewer"], id, status, "", pub); e != nil {
			t.Fatal(e)
		}
	}
	var zipbuf bytes.Buffer
	z := zip.NewWriter(&zipbuf)
	f, _ := z.Create("demo/SKILL.md")
	fmt.Fprint(f, "---\nname: demo\ndescription: Demo skill\n---\nTest")
	z.Close()
	cases := []struct {
		k, path, table string
		input          any
	}{{"model", "/models", "models", resource.Object{"model_id": "demo", "display_name": "Demo", "protocol": "openai_chat_completions", "base_url": "https://example.com/v1", "api_key": "private-demo-value", "advanced_config": resource.Object{"context_window_tokens": 8192, "max_output_tokens": 256}}}, {"kb", "/kb", "knowledge_bases", resource.Object{"name": "KB"}}, {"rule", "/rules", "rules", resource.Object{"name": "Rule", "content": "Original"}}, {"expert", "/experts", "experts", resource.Object{"name": "Expert", "prompt": "Original"}}, {"connector", "/connectors", "connectors", resource.Object{"name": "Connector", "authorization_mode": "none", "url": "https://example.com/mcp"}}, {"skill", "/skills", "skills", zipbuf.Bytes()}}
	for _, tc := range cases {
		t.Run(tc.k, func(t *testing.T) {
			out := call("POST", tc.path, "author", tc.input, "", 202)
			id, req := out.String("id"), out.String("approval_id")
			if id == "" || out["resource_id"] != id || req == "" || out["review_status"] != "pending" || out["has_effective_content"] != false || out["waiting_for_content"] != false {
				t.Fatalf("新增待审回执错误: %v", out)
			}
			var count int
			countEffective := func(want int) {
				t.Helper()
				if e := pool.QueryRow(ctx, "SELECT count(*) FROM "+tc.table+" WHERE id=$1", id).Scan(&count); e != nil || count != want {
					t.Fatalf("正式资源数量 %d，期望 %d：%v", count, want, e)
				}
			}
			countEffective(0)
			listField := strings.TrimPrefix(tc.path, "/")
			if tc.k == "kb" {
				listField = "knowledge_bases"
			}
			find := func(actor string) resource.Object {
				t.Helper()
				resp := call("GET", tc.path, actor, nil, "", 200)
				var found resource.Object
				for _, v := range resp[listField].([]any) {
					o := resource.Object(v.(map[string]any))
					if o.String("id") == id {
						if found != nil {
							t.Fatal("同一资源重复出现")
						}
						found = o
					}
				}
				return found
			}
			if o := find("author"); o.String("pending_action") != "create" || o.Bool("available") || o["download_path"] != nil || o["model"] != nil || o["draft"] != nil || find("other") != nil {
				t.Fatalf("首版草稿目录隔离错误: %v", o)
			}
			detail := tc.path + "/" + id
			got := call("GET", detail, "author", nil, "", 200)
			if got["draft"] == nil || strings.Contains(fmt.Sprint(got), "private-demo-value") {
				t.Fatal("回填缺失或含密钥")
			}
			call("GET", detail, "other", nil, "", 404)
			if tc.k == "skill" {
				call("GET", detail+"/package", "author", nil, "", 404)
			}
			checkInventory := func(status any, effective bool) {
				t.Helper()
				list := call("GET", "/resources/mine?resource_type="+tc.k, "author", nil, "", 200)
				items, ok := list["items"].([]any)
				if !ok || list.Int("total") != 1 || len(items) != 1 {
					t.Fatalf("作者列表错误: %v", list)
				}
				row := items[0].(map[string]any)
				state, present := row["review_status"]
				if !present || row["id"] != id || state != status || row["has_effective_content"] != effective || (row["draft"] != nil) != (status != nil) || (row["approval_id"] != nil) != (status != nil) {
					t.Fatalf("作者列表状态错误: %v", row)
				}
			}
			checkInventory("pending", false)
			call("GET", "/approvals/"+req, "other", nil, "", 404)
			if _, e := store.Decide(ctx, users["other"], req, "approved", "", pub); e == nil {
				t.Fatal("成员不应有审核权")
			}
			a := call("GET", "/approvals/"+req, "author", nil, "", 200)
			if strings.Contains(fmt.Sprint(a), "private-demo-value") {
				t.Fatal("摘要泄露密钥")
			}
			decide(req, "approved")
			countEffective(1)
			checkInventory(nil, true)
			if _, e := store.Decide(ctx, users["reviewer"], req, "rejected", "", pub); e == nil {
				t.Fatal("重复决定")
			}
			share := resource.Object{"resources": []resource.Object{{"type": tc.k, "id": id}}, "user_ids": []string{users["other"]}}
			pending := call("POST", "/resources/shares", "author", share, "", 202)
			if pending["review_status"] != "pending" || pending["has_effective_content"] != true || pending["waiting_for_content"] != false {
				t.Fatalf("已有正式内容的分享回执错误: %v", pending)
			}
			checkGrant := func(want int) {
				t.Helper()
				if e := pool.QueryRow(ctx, "SELECT count(*) FROM resource_access_grants WHERE resource_id=$1 AND user_id=$2", id, users["other"]).Scan(&count); e != nil || count != want {
					t.Fatalf("授权数量 %d，期望 %d：%v", count, want, e)
				}
			}
			checkGrant(0)
			history := call("GET", "/resources/shares?resource_type="+tc.k+"&resource_id="+id, "author", nil, "", 200)
			if len(history["requests"].([]any)) != 1 || len(history["grants"].([]any)) != 0 || len(history["pending_shares"].([]any)) != 1 || history["pending_shares"].([]any)[0].(map[string]any)["subject_id"] != users["other"] {
				t.Fatal(history)
			}
			decide(pending.String("approval_id"), "approved")
			checkGrant(1)
			call("DELETE", "/resources/shares", "author", share, "", 204)
			checkGrant(0)
			field := "name"
			match := ""
			edit := resource.Object{"name": "changed"}
			if tc.k == "model" {
				field = "display_name"
				for k, v := range tc.input.(resource.Object) {
					edit[k] = v
				}
				edit[field] = "changed"
				delete(edit, "api_key")
			} else {
				var rev int
				if e := pool.QueryRow(ctx, "SELECT revision FROM "+tc.table+" WHERE id=$1", id).Scan(&rev); e != nil {
					t.Fatal(e)
				}
				match = fmt.Sprintf("\"%d\"", rev)
			}
			read := func() string {
				var name string
				if e := pool.QueryRow(ctx, "SELECT "+field+" FROM "+tc.table+" WHERE id=$1", id).Scan(&name); e != nil {
					t.Fatal(e)
				}
				return name
			}
			before := read()
			if tc.k == "rule" {
				edit["content"] = "Updated"
			}
			res := call("PUT", tc.path+"/"+id, "author", edit, match, 202)
			if o := find("author"); o.String("pending_action") != "update" || o[field] != before {
				t.Fatalf("待审更新替换了正式目录: %v", o)
			}
			checkInventory("pending", true)
			decide(res.String("approval_id"), "rejected")
			checkInventory("rejected", true)
			if o := call("GET", detail, "author", nil, "", 200); o.String("review_status") != "rejected" || o["pending_action"] != nil || o["draft"] == nil {
				t.Fatal(o)
			}
			if read() != before {
				t.Fatal("拒绝不应更改现有资源")
			}
			res = call("PUT", tc.path+"/"+id, "author", edit, match, 202)
			again := call("PUT", tc.path+"/"+id, "author", edit, match, 202)
			if again.String("approval_id") != res.String("approval_id") {
				t.Fatal("待审单重复创建")
			}
			decide(res.String("approval_id"), "approved")
			if read() != "changed" {
				t.Fatal("草稿未发布")
			}
			if tc.k == "kb" {
				rev := func() string {
					var n int
					if e := pool.QueryRow(ctx, "SELECT revision FROM knowledge_bases WHERE id=$1", id).Scan(&n); e != nil {
						t.Fatal(e)
					}
					return fmt.Sprintf("\"%d\"", n)
				}
				req := call("PUT", "/kb/permissions/update", "author", resource.Object{"kb_id": id, "grants": []resource.Object{{"user_id": users["other"], "access_level": "read_write"}}}, rev(), 202)
				checkGrant(0)
				decide(req.String("approval_id"), "approved")
				checkGrant(1)
				call("PUT", "/kb/permissions/update", "author", resource.Object{"kb_id": id, "grants": []any{}}, rev(), 200)
				checkGrant(0)
			}
		})
	}
	t.Run("首版草稿头像", func(t *testing.T) { testFirstDraftAvatars(t, root, avatars, decide) })
	t.Run("审核交错", func(t *testing.T) { testReviewInteractions(t, call, decide, users, zipbuf.Bytes(), pool, root, set) })
	// A share can be decided before the first content submission is published.
	fresh := call("POST", "/rules", "author", resource.Object{"name": "First draft", "content": "not public"}, "", 202)
	target := fresh.String("id")
	early := call("POST", "/resources/shares", "author", resource.Object{"resources": []resource.Object{{"type": "rule", "id": target}}, "user_ids": []string{users["other"]}}, "", 202)
	if early["has_effective_content"] != false || early["waiting_for_content"] != true || early["review_status"] != "pending" {
		t.Fatalf("未发布资源的分享回执错误: %v", early)
	}
	decide(early.String("approval_id"), "approved")
	viewShare := func(waiting bool) {
		a := call("GET", "/approvals/"+early.String("approval_id"), "author", nil, "", 200)
		if a["status"] != "approved" || a["waiting_for_content"] != waiting || a["reviewer_id"] != users["reviewer"] || a["decided_at"] == nil {
			t.Fatalf("分享决定与生效状态不符: %v", a)
		}
	}
	viewShare(true)
	shareState := call("GET", "/resources/shares?resource_type=rule&resource_id="+target, "author", nil, "", 200)
	if rows := shareState["pending_shares"].([]any); len(rows) != 1 || rows[0].(map[string]any)["status"] != "waiting_for_content" || len(shareState["grants"].([]any)) != 0 {
		t.Fatal(shareState)
	}
	retry := call("POST", "/resources/shares", "author", resource.Object{"resources": []resource.ShareResource{{Type: "rule", ID: target}}, "user_ids": []string{users["other"]}}, "", 202)
	if retry["waiting_for_content"] != true || retry["approval_id"] != early["approval_id"] {
		t.Fatalf("未发布资源的重复分享回执不一致: %v", retry)
	}
	var n int
	granted := func() int {
		if e := pool.QueryRow(ctx, "SELECT count(*) FROM resource_access_grants WHERE resource_id=$1", target).Scan(&n); e != nil {
			t.Fatal(e)
		}
		return n
	}
	if granted() != 1 {
		t.Fatal("分享获批后应记录授权，无须等待内容发布")
	}
	if edit := call("GET", "/rules/"+target, "author", nil, "", 200); edit["draft"] == nil || edit["has_effective_content"] != false {
		t.Fatal(edit)
	}
	call("GET", "/rules/"+target, "other", nil, "", 404)
	if allowed, e := resource.Allowed(ctx, pool, "rule", target, users["other"]); e != nil || allowed {
		t.Fatalf("未发布内容不应可用: %v %v", allowed, e)
	}
	decide(fresh.String("approval_id"), "approved")
	viewShare(false)
	if allowed, e := resource.Allowed(ctx, pool, "rule", target, users["other"]); e != nil || !allowed {
		t.Fatalf("正式内容与授权同时存在后应可用: %v %v", allowed, e)
	}
	if granted() != 1 {
		t.Fatal("发布首版未激活获批的分享")
	}
	// Publication and authorization are independent, including when policy changes.
	input := resource.Object{"model_id": "policy-switch", "display_name": "切换策略的模型", "protocol": "openai_chat_completions", "base_url": "https://example.com/v1", "api_key": "test", "advanced_config": resource.Object{"context_window_tokens": 8192, "max_output_tokens": 256}}
	modelDraft := call("POST", "/models", "author", input, "", 202)
	modelID := modelDraft.String("resource_id")
	requestShare := func(recipient string) string {
		return call("POST", "/resources/shares", "author", resource.Object{"resources": []resource.Object{{"type": "model", "id": modelID}}, "user_ids": []string{users[recipient]}}, "", 202).String("approval_id")
	}
	approved := requestShare("other")
	decide(approved, "approved")
	pending := requestShare("reviewer")
	checkDeferred := func(waiting bool, grantCount int) {
		t.Helper()
		approval := call("GET", "/approvals/"+approved, "author", nil, "", 200)
		if approval["status"] != "approved" || approval["waiting_for_content"] != waiting {
			t.Fatalf("分享状态错误: %v", approval)
		}
		var actual int
		if err := pool.QueryRow(ctx, "SELECT count(*) FROM resource_access_grants WHERE resource_type='model' AND resource_id=$1 AND user_id=$2", modelID, users["other"]).Scan(&actual); err != nil || actual != grantCount {
			t.Fatalf("接收方授权数为 %d，预期 %d: %v", actual, grantCount, err)
		}
	}
	policy["model"] = memberpolicy.Modes{Write: "allow", Share: "approval"}
	b, err := json.Marshal(policy)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = settings.Put(ctx, memberpolicy.Key, b, 1, users["reviewer"]); err != nil {
		t.Fatal(err)
	}
	checkDeferred(true, 1)
	if edit := call("GET", "/models/"+modelID, "author", nil, "", 200); edit["pending_action"] != "create" {
		t.Fatal(edit)
	}
	call("PUT", "/models/"+modelID, "author", input, "", 200)
	checkDeferred(false, 1)
	if p := call("GET", "/approvals/"+pending, "author", nil, "", 200); p["status"] != "pending" {
		t.Fatalf("未批准的分享状态改变: %v", p)
	}
	var unapprovedGrants int
	if err = pool.QueryRow(ctx, "SELECT count(*) FROM resource_access_grants WHERE resource_type='model' AND resource_id=$1 AND user_id=$2", modelID, users["reviewer"]).Scan(&unapprovedGrants); err != nil || unapprovedGrants != 0 {
		t.Fatalf("向未获批准的接收方授予了权限: %d, %v", unapprovedGrants, err)
	}
	set("deny")
	for _, tc := range cases {
		call("POST", tc.path, "author", tc.input, "", 403)
		call("POST", tc.path, "reviewer", tc.input, "", 403)
	}
	set("approval")
	superSkill := call("POST", "/skills", "reviewer", zipbuf.Bytes(), "", 202)
	sid := superSkill.String("id")
	call("GET", "/skills/"+sid+"/manifest", "reviewer", nil, "", 200)
	call("GET", "/skills/"+sid+"/package", "reviewer", nil, "", 404)
	call("GET", "/skills/"+sid+"/manifest", "author", nil, "", 404)
	set("allow")
	call("POST", "/rules", "author", resource.Object{"name": "Direct", "content": "ok"}, "", 201)
}
