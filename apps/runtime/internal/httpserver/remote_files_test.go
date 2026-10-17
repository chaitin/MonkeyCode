// [INPUT]: 依赖真实工作区、符号链接和远程文件内容入口。
// [OUTPUT]: 验证根目录限制、范围读取、活动文档下载及文件大小上限。
// [POS]: 文件验签之后的磁盘与 HTTP 边界回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package httpserver

import (
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/filegrant"
)

func TestGrantedFileUsesOpenedWorkspaceRootAndRange(t *testing.T) {
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "file.bin"), []byte("0123456789"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		method, rangeHeader string
		code                int
		body                string
	}{{"GET", "", 200, "0123456789"}, {"GET", "bytes=2-4", 206, "234"}, {"GET", "bytes=-2", 206, "89"}, {"HEAD", "", 200, ""}, {"GET", "bytes=0-1,3-4", 416, "invalid_range"}} {
		r := httptest.NewRequest(tc.method, "http://device.internal/files/grant/file.bin", nil)
		if tc.rangeHeader != "" {
			r.Header.Set("Range", tc.rangeHeader)
		}
		w := httptest.NewRecorder()
		ServeGrantedFile(w, r, root, "file.bin", filegrant.Download)
		if w.Code != tc.code || w.Body.String() != tc.body {
			t.Fatalf("%s %s: %d %q", tc.method, tc.rangeHeader, w.Code, w.Body.String())
		}
	}
	file, err := os.Create(filepath.Join(root, "large.bin"))
	if err != nil {
		t.Fatal(err)
	}
	if err := file.Truncate(maxFileBytes + 1); err != nil {
		t.Fatal(err)
	}
	_ = file.Close()
	w := httptest.NewRecorder()
	ServeGrantedFile(w, httptest.NewRequest("GET", "http://device.internal/", nil), root, "large.bin", filegrant.Download)
	if w.Code != 413 {
		t.Fatalf("size limit: %d", w.Code)
	}
}

func TestGrantedFileFingerprintChangesWithTheSource(t *testing.T) {
	root := t.TempDir()
	path := filepath.Join(root, "file.bin")
	if err := os.WriteFile(path, []byte("first"), 0600); err != nil {
		t.Fatal(err)
	}
	read := func() string {
		w := httptest.NewRecorder()
		ServeGrantedFile(w, httptest.NewRequest("HEAD", "http://device.internal/", nil), root, "file.bin", filegrant.Download)
		if w.Code != 200 {
			t.Fatalf("HEAD: %d", w.Code)
		}
		return w.Header().Get("ETag")
	}
	first := read()
	if !strings.HasPrefix(first, `W/"`) {
		t.Fatalf("missing weak fingerprint: %s", first)
	}
	if err := os.WriteFile(path, []byte("second version"), 0600); err != nil {
		t.Fatal(err)
	}
	if next := read(); next == first {
		t.Fatal("modified source retained its fingerprint")
	}
}

func TestGrantedActiveContentCannotExecuteAtSharedFileOrigin(t *testing.T) {
	root := t.TempDir()
	for _, name := range []string{"page.html", "script.js", "image.svg"} {
		if err := os.WriteFile(filepath.Join(root, name), []byte("active content"), 0600); err != nil {
			t.Fatal(err)
		}
		w := httptest.NewRecorder()
		ServeGrantedFile(w, httptest.NewRequest("GET", "http://device.internal/", nil), root, name, filegrant.Resource)
		if w.Code != 200 || w.Header().Get("Content-Type") != "application/octet-stream" || !strings.Contains(w.Header().Get("Content-Disposition"), "attachment") || !strings.Contains(w.Header().Get("Content-Security-Policy"), "sandbox") {
			t.Fatalf("active response: %d %v", w.Code, w.Header())
		}
	}
}

func TestGrantedFileCannotFollowAReplacementOutsideWorkspace(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("symlink creation requires privileges")
	}
	root, outside := t.TempDir(), t.TempDir()
	if err := os.WriteFile(filepath.Join(outside, "secret.txt"), []byte("outside secret"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(root, "assets")); err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	ServeGrantedFile(w, httptest.NewRequest("GET", "http://device.internal/", nil), root, "assets/secret.txt", filegrant.Resource)
	if w.Code != 404 || strings.Contains(w.Body.String(), "outside secret") {
		t.Fatalf("workspace escaped: %d %s", w.Code, w.Body.String())
	}
}
