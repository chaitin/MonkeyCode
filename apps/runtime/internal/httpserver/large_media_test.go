// [INPUT]: 真实磁盘文件、工作区根句柄、本机/远程文件入口及可选大视频工作区。
// [OUTPUT]: 验证媒体范围请求、文档预算与预检后文件替换；提供手动浏览器验收服务。
// [POS]: 大媒体传输回归，浏览器夹具不进入产品二进制。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package httpserver

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestLargeMediaIsStreamedWithoutDocumentBudget(t *testing.T) {
	root := t.TempDir()
	for _, name := range []string{"movie.mp4", "voice.wav", "large.pdf"} {
		file, err := os.Create(filepath.Join(root, name))
		if err != nil {
			t.Fatal(err)
		}
		if err := file.Truncate(maxFileBytes + 1024); err != nil {
			t.Fatal(err)
		}
		file.Close()
	}
	files := NewWorkspaceFiles(func(string) string { return root })
	for _, name := range []string{"movie.mp4", "voice.wav", "large.pdf"} {
		link, err := files.Link("session", name, 0, false)
		if err != nil {
			t.Fatal(err)
		}
		parts := strings.SplitN(strings.TrimPrefix(link, "/files/"), "/", 2)
		for _, remote := range []bool{false, true} {
			for _, method := range []string{"HEAD", "GET"} {
				r := httptest.NewRequest(method, link+"?download=1", nil)
				r.Header.Set("Range", "bytes=-16")
				w := httptest.NewRecorder()
				if remote {
					ServeGrantedFile(w, r, root, name, "download")
				} else {
					files.Serve(w, r, parts[0], parts[1])
				}
				want := 206
				if name == "large.pdf" {
					want = 413
				}
				if w.Code != want {
					t.Fatalf("%s remote=%v %s: status=%d", name, remote, method, w.Code)
				}
				if want == 206 {
					if w.Header().Get("Content-Length") != "16" || !strings.Contains(w.Header().Get("Content-Disposition"), "attachment") {
						t.Fatalf("missing range/download headers: %v", w.Header())
					}
					if method == "GET" && w.Body.Len() != 16 {
						t.Fatalf("read whole media: %d", w.Body.Len())
					}
				}
			}
		}
	}
}

func TestSendFileRechecksOpenedIdentityAndDocumentBudget(t *testing.T) {
	directory := t.TempDir()
	root, err := os.OpenRoot(directory)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	target := filepath.Join(directory, "document.pdf")
	if err := os.WriteFile(target, []byte("original"), 0600); err != nil {
		t.Fatal(err)
	}
	info, err := root.Lstat("document.pdf")
	if err != nil {
		t.Fatal(err)
	}
	replacement := filepath.Join(directory, "replacement.pdf")
	if err := os.WriteFile(replacement, []byte("must not be served"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(replacement, target); err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	sendFile(w, httptest.NewRequest("GET", "/document.pdf", nil), root, "document.pdf", info, "application/pdf")
	if w.Code != http.StatusNotFound || strings.Contains(w.Body.String(), "must not be served") {
		t.Fatalf("replaced file accepted: %d %q", w.Code, w.Body.String())
	}
	info, err = root.Lstat("document.pdf")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Truncate(target, maxFileBytes+1); err != nil {
		t.Fatal(err)
	}
	w = httptest.NewRecorder()
	sendFile(w, httptest.NewRequest("HEAD", "/document.pdf", nil), root, "document.pdf", info, "application/pdf")
	if w.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("grown document bypassed budget: %d", w.Code)
	}
}

// 首次设置响应头时，身份预检已完成，文件尚未打开；在此模拟路径被替换。
type beforeFileOpenWriter struct {
	*httptest.ResponseRecorder
	before func()
}

func (w *beforeFileOpenWriter) Header() http.Header {
	if before := w.before; before != nil {
		w.before = nil
		before()
	}
	return w.ResponseRecorder.Header()
}

func TestWorkspaceFilesRejectsReplacementWithSameSizeAndModTime(t *testing.T) {
	directory := t.TempDir()
	target, replacement := filepath.Join(directory, "document.pdf"), filepath.Join(directory, "replacement.pdf")
	modified := time.Unix(1700000000, 0)
	for path, content := range map[string]string{target: "original", replacement: "replaced"} {
		if err := os.WriteFile(path, []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(path, modified, modified); err != nil {
			t.Fatal(err)
		}
	}
	files := NewWorkspaceFiles(func(string) string { return directory })
	link, err := files.Link("session", "document.pdf", 0, false)
	if err != nil {
		t.Fatal(err)
	}
	parts := strings.SplitN(strings.TrimPrefix(link, "/files/"), "/", 2)
	before := httptest.NewRecorder()
	files.Serve(before, httptest.NewRequest("GET", link, nil), parts[0], parts[1])
	if before.Code != http.StatusOK || before.Body.String() != "original" {
		t.Fatalf("unchanged workspace file rejected: %d %q", before.Code, before.Body.String())
	}
	replaced := false
	w := &beforeFileOpenWriter{ResponseRecorder: httptest.NewRecorder(), before: func() {
		if err := os.Rename(replacement, target); err != nil {
			t.Fatal(err)
		}
		replaced = true
	}}
	files.Serve(w, httptest.NewRequest("GET", link, nil), parts[0], parts[1])
	if !replaced || w.Code != http.StatusNotFound || strings.Contains(w.Body.String(), "replaced") {
		t.Fatalf("replacement accepted by workspace entry: changed=%v status=%d body=%q", replaced, w.Code, w.Body.String())
	}
}

// 由 large-video.browser.mjs 显式启动；普通 go test 不开启服务。
func TestLargeMediaBrowserHarness(t *testing.T) {
	root := os.Getenv("MONKEYAI_VIDEO_TEST_WORKSPACE")
	if root == "" {
		t.Skip("manual browser harness")
	}
	files := NewWorkspaceFiles(func(string) string { return root })
	stopped := make(chan struct{}, 1)
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/link" {
			ttl := 12 * time.Hour
			if r.URL.Query().Get("short") == "1" {
				ttl = time.Second
			}
			url, err := files.Link("large-video-test", r.URL.Query().Get("path"), ttl, true)
			if err != nil {
				http.Error(w, "invalid path", 400)
				return
			}
			if r.URL.Query().Get("download") == "1" {
				url += "?download=1"
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]string{"url": url})
			return
		}
		if r.URL.Path == "/stop" {
			w.WriteHeader(204)
			select {
			case stopped <- struct{}{}:
			default:
			}
			return
		}
		parts := strings.SplitN(strings.TrimPrefix(r.URL.EscapedPath(), "/files/"), "/", 2)
		if len(parts) != 2 || !strings.HasPrefix(r.URL.Path, "/files/") {
			http.NotFound(w, r)
			return
		}
		files.Serve(w, r, parts[0], parts[1])
	})
	server := httptest.NewServer(handler)
	defer server.Close()
	fmt.Println("VIDEO_TEST_SERVER=" + server.URL)
	select {
	case <-stopped:
	case <-time.After(30 * time.Minute):
		t.Fatal("browser harness timeout")
	}
}
