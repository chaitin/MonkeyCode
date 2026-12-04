package resourceimport

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/clientdist"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/designcatalog"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/setting"
	"github.com/go-chi/chi/v5"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"os"
	"strings"
	"testing"
)

func TestClientDistributionRoundTrip(t *testing.T) {
	if os.Getenv("MONKEYAI_TEST_CLIENT_DIST") != "1" {
		t.Skip("需要隔离的 PostgreSQL 与 RustFS")
	}
	ctx := t.Context()
	db := uploadDatabase(t)
	st, e := resource.NewS3(ctx)
	if e != nil {
		t.Fatal(e)
	}
	if e = st.Init(ctx); e != nil {
		t.Fatal(e)
	}
	target, _ := url.Parse(os.Getenv("MONKEYAI_S3_ENDPOINT"))
	proxy := httputil.NewSingleHostReverseProxy(target)
	read := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.URL.Path = "/monkeyai-client-downloads/releases" + r.URL.Path
		proxy.ServeHTTP(w, r)
	}))
	defer read.Close()
	t.Setenv("MONKEYAI_CLIENT_DOWNLOAD_ROOT", read.URL+"/")
	old := http.DefaultTransport
	http.DefaultTransport = read.Client().Transport
	defer func() { http.DefaultTransport = old }()
	uploads := NewService(db, st)
	s := clientdist.New(db, uploads, read.URL, t.TempDir())
	ident := identity.NewService(db, nil, read.URL).WithClientUpdates(s.Updates)
	router := chi.NewRouter()
	s.RegisterPublic(router)
	router.Mount("/auth", ident.AuthRouter())
	router.Route("/admin", func(r chi.Router) { r.Use(ident.RequireAdmin); uploads.RegisterAdmin(r); s.RegisterAdmin(r) })
	user := resource.ID()
	token := resource.ID()
	_, e = db.Exec(ctx, "INSERT INTO users(id,name,email,role) VALUES($1,'测试','dist@example.test','admin')", user)
	if e != nil {
		t.Fatal(e)
	}
	_, e = db.Exec(ctx, "INSERT INTO browser_sessions(token_hash,user_id,authentication_method,expires_at) VALUES($1,$2,'password',now()+interval '1 hour')", fmt.Sprintf("%x", sha256.Sum256([]byte(token))), user)
	if e != nil {
		t.Fatal(e)
	}
	call := func(method, path string, body any, status int) map[string]any {
		t.Helper()
		raw, _ := json.Marshal(body)
		h := "application/json"
		if b, ok := body.([]byte); ok {
			h = "application/octet-stream"
			raw = b
		}
		r := httptest.NewRequest(method, path, bytes.NewReader(raw))
		r.Header.Set("Content-Type", h)
		if h != "application/json" {
			r.Header.Set("X-Content-SHA256", designcatalog.Hash(raw))
		}
		if strings.HasPrefix(path, "/admin/") {
			r.AddCookie(&http.Cookie{Name: "monkeyai_session", Value: token})
		}
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("%s %s: %d %s", method, path, w.Code, w.Body.String())
		}
		var v map[string]any
		json.Unmarshal(w.Body.Bytes(), &v)
		return v
	}
	const base = "/admin/client-distribution"
	const oss = "/admin/settings/object-storage"
	initial := call("GET", base, nil, 200)
	if initial["mode"] != "offline" || len(call("GET", "/downloads.json", nil, 200)) != 0 {
		t.Fatal("未发布的新实例应为离线源且下载列表为空", initial)
	}
	updates := call("GET", "/auth/branding", nil, 200)["client_updates"].(map[string]any)
	if updates["mode"] != "offline" || len(updates["feed_urls"].(map[string]any)) != 0 {
		t.Fatal("离线源不应向终端返回厂商更新地址", updates)
	}
	call("PATCH", base+"/mode", map[string]any{"mode": "online", "revision": initial["revision"]}, 200)
	if call("GET", "/downloads.json", nil, 200)["windows"] == nil {
		t.Fatal("在线基线丢失")
	}
	online := call("GET", base, nil, 200)
	call("PATCH", base+"/mode", map[string]any{"mode": "offline", "revision": online["revision"]}, 200)
	if len(call("GET", "/downloads.json", nil, 200)) != 0 {
		t.Fatal("离线回退公网")
	}
	call("POST", oss+"/test", nil, 200)
	publish := func(v string) {
		t.Helper()
		mobile := []byte(fmt.Sprintf(`{"versions":{"%s":{"ios":{"appStoreUrl":"https://apps.apple.com/test"}}}}`, v))
		name := "client-dist-objects/mobile/release-ios.json"
		m := map[string]any{"publisher_id": "p", "release_id": v, "version": 1, "generated_at": "2026-11-30T00:00:00Z", "client_dist": map[string]any{"schema_version": 1, "version": v, "targets": []string{"mobile/ios"}, "files": []any{map[string]any{"path": name, "size": len(mobile), "sha256": designcatalog.Hash(mobile)}}}}
		raw, _ := json.Marshal(m)
		m["manifest_sha256"], _ = designcatalog.ManifestDigest(raw)
		raw, _ = json.Marshal(m)
		var buf bytes.Buffer
		z := zip.NewWriter(&buf)
		f, _ := z.Create("manifest.json")
		f.Write(raw)
		f, _ = z.Create(name)
		f.Write(mobile)
		z.Close()
		u := call("POST", "/admin/resource-import-uploads", map[string]any{"purpose": "client", "files": []UploadFile{{"client.zip", int64(buf.Len())}}}, 201)
		id := u["id"].(string)
		call("PUT", "/admin/resource-import-uploads/"+id+"/chunks/0", buf.Bytes(), 204)
		prev := call("POST", base+"/preview", map[string]any{"upload_id": id}, 200)
		in := map[string]any{"upload_id": id, "revision": prev["revision"], "package_sha256": "wrong"}
		before := call("GET", "/admin/resource-imports", nil, 200)["items"].([]any)
		call("POST", base+"/publish", in, 400)
		if items := call("GET", "/admin/resource-imports", nil, 200)["items"].([]any); len(items) != len(before) {
			t.Fatal("发布失败不能产生成功导入记录")
		}
		in["package_sha256"] = prev["package_sha256"]
		call("POST", base+"/publish", in, 200)
	}
	publish("1.0.0")
	first := call("GET", base, nil, 200)
	writer := httptest.NewTLSServer(httputil.NewSingleHostReverseProxy(target))
	defer writer.Close()
	cfg := map[string]any{"kind": "oss", "endpoint": writer.URL, "bucket": "monkeyai-client-downloads", "prefix": "releases/external", "region": "us-east-1", "download_root": read.URL + "/external/", "access_key": os.Getenv("MONKEYAI_S3_ACCESS_KEY")}
	call("PUT", oss, map[string]any{"destination": cfg, "secret": os.Getenv("MONKEYAI_S3_SECRET_KEY"), "revision": first["revision"]}, 200)
	saved := call("GET", base, nil, 200)
	stored := call("GET", oss, nil, 200)
	general := setting.NewService(setting.NewPostgres(db))
	agentCfg, err := general.AgentConfig(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, found := agentCfg.Settings["object_storage"]; found {
		t.Fatal("终端通用配置不得下发系统对象存储")
	}
	var raw string
	if err = db.QueryRow(ctx, "SELECT value::text FROM settings WHERE key='object_storage'").Scan(&raw); err != nil || strings.Contains(raw, os.Getenv("MONKEYAI_S3_SECRET_KEY")) {
		t.Fatal("系统存储设置缺失或含明文密钥")
	}
	if saved["active"] != first["active"] || saved["mode"] != "offline" || saved["destination"] != nil || stored["has_secret"] != true || stored["secret"] != nil {
		t.Fatal("存储切换不应提前发布或返回凭据")
	}
	call("PATCH", base+"/mode", map[string]any{"mode": "online", "revision": first["revision"]}, 412)
	call("POST", oss+"/test", nil, 200)
	publish("1.0.1")
	ext := call("GET", "/auth/branding", nil, 200)["client_updates"].(map[string]any)["feed_urls"].(map[string]any)
	if !strings.HasPrefix(ext["desktop"].(string), read.URL+"/external/") {
		t.Fatal(ext)
	}
	second := call("GET", base, nil, 200)
	call("POST", base+"/rollback", map[string]any{"revision": first["revision"]}, 412)
	call("POST", base+"/rollback", map[string]any{"revision": second["revision"]}, 200)
	if v := call("GET", base, nil, 200); v["active"] != first["active"] {
		t.Fatal(v)
	}
	page := call("GET", "/admin/resource-imports?limit=1", nil, 200)
	for i, v := range []string{"1.0.1", "1.0.0"} {
		items := page["items"].([]any)
		if len(items) != 1 {
			t.Fatal(page)
		}
		row := items[0].(map[string]any)
		release := row["client_release"].(map[string]any)
		if row["publisher"] != "p" || row["release_id"] != v || row["status"] != "succeeded" || release["version"] != v || release["targets"].([]any)[0] != "mobile/ios" {
			t.Fatal(row)
		}
		detail := call("GET", "/admin/resource-imports/"+row["id"].(string), nil, 200)
		if detail["id"] != row["id"] || detail["client_release"].(map[string]any)["version"] != v {
			t.Fatal(detail)
		}
		if i == 0 {
			page = call("GET", "/admin/resource-imports?limit=1&cursor="+page["next_cursor"].(string), nil, 200)
		} else if page["next_cursor"] != nil {
			t.Fatal("回滚不应新增导入记录", page)
		}
	}
	if v := call("GET", "/downloads.json", nil, 200); v["ios"] != "https://apps.apple.com/test" || len(v) != 1 {
		t.Fatal(v)
	}
	branding := call("GET", "/auth/branding", nil, 200)
	updates = branding["client_updates"].(map[string]any)
	feed := updates["feed_urls"].(map[string]any)["mobile"].(string)
	r, _ := http.NewRequest("GET", feed+"release-ios.json", nil)
	r.Header.Set("Range", "bytes=0-0")
	res, e := read.Client().Do(r)
	if e != nil {
		t.Fatal(e)
	}
	defer res.Body.Close()
	if res.StatusCode != 206 || res.ContentLength != 1 {
		t.Fatal(res.Status)
	}
}
