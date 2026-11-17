// [INPUT]: 实际 MCP HTTP 请求、范围凭据与临时文件。
// [OUTPUT]: 验证单工具契约、严格参数、元数据隔离、逐项核验与安全回环探测。
// [POS]: 不连接第三方服务；不执行命令。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package delivery

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestParseRejectsModelIdentityAndDefaultsToCards(t *testing.T) {
	for _, raw := range []string{`{}`, `{"items":[]}`, `{"items":[{"target":"/a","sessionId":"forged"}]}`, `{"items":[{"target":"/a"}],"session_id":"forged"}`, `{"items":[{"target":"/a"}],"display":"always"}`, `{"items":[{"target":"/a"}]} {}`} {
		if _, _, err := Parse(json.RawMessage(raw)); err == nil {
			t.Fatal("接受无效参数", raw)
		}
	}
	a, h, err := Parse(json.RawMessage(`{"items":[{"target":"/a"}]}`))
	if err != nil || a.Display != "none" {
		t.Fatal(err)
	}
	_, explicit, _ := Parse(json.RawMessage(`{"display":"none","items":[{"target":"/a"}]}`))
	if h != explicit {
		t.Fatal("等价参数不是同一幂等身份")
	}
}
func TestGatewayListsOnlyPresentFilesAndRevokesScope(t *testing.T) {
	calls := 0
	g := New(func(ctx context.Context, scope string, meta Meta, r Request, hash string) (any, error) {
		calls++
		if scope != "s" || meta.ToolCallID != "call" {
			t.Error("来源上下文丢失")
		}
		return map[string]any{"accepted": true}, nil
	})
	g.Attach("http://127.0.0.1")
	server := g.Bind("s")
	send := func(method, params, auth string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodPost, Path, strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"`+method+`","params":`+params+`}`))
		r.Header.Set("Authorization", auth)
		w := httptest.NewRecorder()
		g.ServeHTTP(w, r)
		return w
	}
	list := send("tools/list", "{}", server.Headers["Authorization"])
	if list.Code != 200 || strings.Count(list.Body.String(), `"name":"present_files"`) != 1 {
		t.Fatal(list.Body.String())
	}
	bad := send("tools/call", `{"name":"present_files","arguments":{"items":[{"target":"/a"}]}}`, server.Headers["Authorization"])
	if calls != 0 || !strings.Contains(bad.Body.String(), "error") {
		t.Fatal("缺少可信元数据仍调用业务")
	}
	send("tools/call", `{"name":"present_files","arguments":{"items":[{"target":"/a"}]},"_meta":{"session_id":"s","tool_call_id":"call"}}`, server.Headers["Authorization"])
	if calls != 1 {
		t.Fatal("真实调用未受理")
	}
	if send("tools/list", "{}", "Bearer host-token").Code != 401 {
		t.Fatal("宿主凭据获得交付权限")
	}
	g.Forget("s")
	if send("tools/list", "{}", server.Headers["Authorization"]).Code != 401 {
		t.Fatal("已撤销凭据仍有效")
	}
}
func TestValidateUsesAllowedFilesAndDoesNotPromoteOtherTypes(t *testing.T) {
	root := t.TempDir()
	names := []string{"a.pdf", "b.pptx", "c.docx", "d.xlsx", "e.html", "source.py", "old.doc"}
	request := Request{Items: []Item{}}
	for _, name := range names {
		path := filepath.Join(root, name)
		if os.WriteFile(path, []byte("fixture"), 0600) != nil {
			t.Fatal(name)
		}
		request.Items = append(request.Items, Item{Target: path})
	}
	request.Items = append(request.Items, Item{Target: filepath.Join(root, "missing.pdf")}, Item{Target: "https://example.invalid/?access_token=secret"}, Item{Target: root})
	items, failed := Validate(context.Background(), root, request, false)
	if len(items) != 7 || len(failed) != 3 || items[5].Preview != "" || items[6].Preview != "" {
		t.Fatal(items, failed)
	}
	for _, item := range items {
		if item.ID == "" || !filepath.IsAbs(item.Target) {
			t.Fatal("目标未规范化")
		}
	}
	outside := t.TempDir()
	path := filepath.Join(outside, "report.pdf")
	_ = os.WriteFile(path, []byte("x"), 0600)
	if err := os.Symlink(path, filepath.Join(root, "link.pdf")); err != nil {
		t.Fatal(err)
	}
	items, failed = Validate(context.Background(), root, Request{Items: []Item{{Target: filepath.Join(root, "link.pdf")}}}, false)
	if len(items) != 0 || len(failed) != 1 {
		t.Fatal("工作区外符号链接被交付")
	}
}
func TestLoopbackProbeRequiresServiceAndNeverFollowsRedirect(t *testing.T) {
	hits := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		if r.Method != "HEAD" {
			t.Error(r.Method)
		}
		if r.URL.Path == "/redirect" {
			http.Redirect(w, r, "https://example.invalid/", 302)
			return
		}
		w.WriteHeader(200)
	}))
	defer server.Close()
	req := Request{Items: []Item{{Target: server.URL}}}
	items, _ := Validate(context.Background(), t.TempDir(), req, false)
	if hits != 0 || items[0].Preview != "" {
		t.Fatal("无本会话服务仍探测")
	}
	items, _ = Validate(context.Background(), t.TempDir(), req, true)
	if hits != 1 || items[0].Preview != "web" {
		t.Fatal("就绪入口未核验")
	}
	req.Items[0].Target += "/redirect"
	items, _ = Validate(context.Background(), t.TempDir(), req, true)
	if hits != 2 || items[0].Preview != "" {
		t.Fatal("重定向被当成已就绪")
	}
}
