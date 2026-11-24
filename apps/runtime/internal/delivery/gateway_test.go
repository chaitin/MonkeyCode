// [INPUT]: 内置工具纯参数、临时文件、可创建时的符号链接与受限本机 HTTP 探针。
// [OUTPUT]: 验证严格参数、拒绝模型自报身份、逐项核验与安全回环探测。
// [POS]: 不连接第三方服务；不执行命令。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package delivery

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"syscall"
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
}

func TestValidateRejectsSymlinkOutsideWorkspace(t *testing.T) {
	root := t.TempDir()
	path := filepath.Join(t.TempDir(), "report.pdf")
	if err := os.WriteFile(path, []byte("x"), 0600); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(root, "link.pdf")
	if err := os.Symlink(path, link); err != nil {
		const windowsPrivilegeNotHeld = syscall.Errno(1314) // ERROR_PRIVILEGE_NOT_HELD
		if runtime.GOOS == "windows" && errors.Is(err, windowsPrivilegeNotHeld) {
			t.Skipf("当前 Windows 账号无权创建测试用符号链接: %v", err)
		}
		t.Fatal(err)
	}
	items, failed := Validate(context.Background(), root, Request{Items: []Item{{Target: link}}}, false)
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
