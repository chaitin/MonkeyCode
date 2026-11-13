// [INPUT]: 临时报告、本机 HMAC 链接与已授权的远程文件入口。
// [OUTPUT]: 验证临时文件真实字节、GET/HEAD/Range、失效与符号链接替换拒绝。
// [POS]: 临时产物内容服务回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package httpserver

import (
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/filegrant"
	"github.com/chaitin/MonkeyAI/runtime/internal/workspace"
)

func TestTemporaryFilesLocalAndRemoteContent(t *testing.T) {
	cwd := t.TempDir()
	root, err := workspace.Root(cwd)
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	path := filepath.Join(dir, "测试 REPORT.md")
	if err := os.WriteFile(path, []byte("# verified report"), 0600); err != nil {
		t.Fatal(err)
	}
	ref := workspace.ResolveReference(cwd, root, path)
	if ref.Status != "resolved" {
		t.Fatalf("resolve: %+v", ref)
	}
	files := NewWorkspaceFiles(func(string) string { return cwd })
	link, err := files.Link("session", ref.Path, 0, false)
	if err != nil {
		t.Fatal(err)
	}
	parts := strings.SplitN(strings.TrimPrefix(link, "/files/"), "/", 2)
	for _, remote := range []bool{false, true} {
		for _, method := range []string{"GET", "HEAD"} {
			for _, partial := range []bool{false, true} {
				request := httptest.NewRequest(method, "http://device.internal"+link, nil)
				if partial {
					request.Header.Set("Range", "bytes=2-9")
				}
				w := httptest.NewRecorder()
				if remote {
					ServeGrantedFile(w, request, cwd, ref.Path, filegrant.Resource)
				} else {
					files.Serve(w, request, parts[0], parts[1])
				}
				status, body := 200, "# verified report"
				if partial {
					status, body = 206, body[2:10]
				}
				if method == "HEAD" {
					body = ""
				}
				if w.Code != status || w.Body.String() != body || w.Header().Get("Content-Type") != "text/plain; charset=utf-8" {
					t.Fatalf("remote=%v %s range=%v: %d %q %v", remote, method, partial, w.Code, w.Body.String(), w.Header())
				}
			}
		}
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	files.Serve(w, httptest.NewRequest("GET", "http://device.internal"+link, nil), parts[0], parts[1])
	if w.Code != 404 {
		t.Fatalf("deleted local: %d", w.Code)
	}
	w = httptest.NewRecorder()
	ServeGrantedFile(w, httptest.NewRequest("GET", "http://device.internal/", nil), cwd, ref.Path, filegrant.Resource)
	if w.Code != 404 {
		t.Fatalf("deleted remote: %d", w.Code)
	}
	forged := "@temporary/" + url.PathEscape(string(os.PathSeparator)) + "/etc/passwd"
	w = httptest.NewRecorder()
	ServeGrantedFile(w, httptest.NewRequest("GET", "http://device.internal/", nil), cwd, forged, filegrant.Resource)
	if w.Code != 404 {
		t.Fatalf("forged root: %d", w.Code)
	}
}

func TestTemporaryFileReplacementCannotFollowSymlink(t *testing.T) {
	cwd := t.TempDir()
	root, _ := workspace.Root(cwd)
	dir := t.TempDir()
	path := filepath.Join(dir, "REPORT.md")
	secret := filepath.Join(t.TempDir(), "secret.md")
	if err := os.WriteFile(path, []byte("report"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(secret, []byte("private content"), 0600); err != nil {
		t.Fatal(err)
	}
	ref := workspace.ResolveReference(cwd, root, path)
	if ref.Status != "resolved" {
		t.Fatalf("reference: %+v", ref)
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(secret, path); err != nil {
		t.Skipf("symlink unavailable: %v", err)
	}
	files := NewWorkspaceFiles(func(string) string { return cwd })
	link, err := files.Link("session", ref.Path, 0, false)
	if err != nil {
		t.Fatal(err)
	}
	parts := strings.SplitN(strings.TrimPrefix(link, "/files/"), "/", 2)
	for _, remote := range []bool{false, true} {
		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", "http://device.internal"+link, nil)
		if remote {
			ServeGrantedFile(w, r, cwd, ref.Path, filegrant.Resource)
		} else {
			files.Serve(w, r, parts[0], parts[1])
		}
		if w.Code != 404 || strings.Contains(w.Body.String(), "private content") {
			t.Fatalf("replacement remote=%v: %d %s", remote, w.Code, w.Body.String())
		}
	}
}
