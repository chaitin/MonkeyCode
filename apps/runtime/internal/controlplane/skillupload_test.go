/**
 * [INPUT]: 依赖 ResourceClient、Windows 路径 ZIP 和 HTTP 替身。
 * [OUTPUT]: 验证新建与替换技能都上传规范化后的完整 ZIP。
 * [POS]: 技能文件读取到控制面 multipart 请求的集成回归测试。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package controlplane

import (
	"archive/zip"
	"bytes"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
)

func TestImportSkillNormalizesWindowsZipForCreateAndReplace(t *testing.T) {
	const id = "33333333-3333-4333-8333-333333333333"
	const manifest = "---\nname: qfile-resolve\ndescription: Resolve files\n---\n# Resolve\n"
	const script = "print('ok')\n"
	var buffer bytes.Buffer
	archive := zip.NewWriter(&buffer)
	for name, content := range map[string]string{"SKILL.md": manifest, `tools\resolve.py`: script} {
		file, err := archive.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := io.WriteString(file, content); err != nil {
			t.Fatal(err)
		}
	}
	if err := archive.Close(); err != nil {
		t.Fatal(err)
	}
	for _, replace := range []bool{false, true} {
		name, method, path := "create", http.MethodPost, "/api/v1/skills"
		if replace {
			name, method, path = "replace", http.MethodPut, path+"/"+id+"/package"
		}
		t.Run(name, func(t *testing.T) {
			var uploads atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Authorization") != "Bearer token" {
					t.Error("missing upload authorization")
					w.WriteHeader(http.StatusUnauthorized)
					return
				}
				if !(replace && r.Method == http.MethodGet && r.URL.Path == "/api/v1/skills/"+id) {
					if r.Method != method || r.URL.Path != path || (replace && r.Header.Get("If-Match") != `"1"`) {
						t.Errorf("unexpected upload: %s %s, If-Match %q", r.Method, r.URL.Path, r.Header.Get("If-Match"))
						w.WriteHeader(http.StatusBadRequest)
						return
					}
					if err := r.ParseMultipartForm(1 << 20); err != nil {
						t.Errorf("multipart: %v", err)
						w.WriteHeader(http.StatusBadRequest)
						return
					}
					defer r.MultipartForm.RemoveAll()
					file, header, err := r.FormFile("package")
					if err != nil {
						t.Errorf("package: %v", err)
						w.WriteHeader(http.StatusBadRequest)
						return
					}
					defer file.Close()
					if header.Header.Get("Content-Type") != "application/zip" {
						t.Error("unexpected package content type")
					}
					data, err := io.ReadAll(file)
					if err != nil {
						t.Errorf("package bytes: %v", err)
						w.WriteHeader(http.StatusBadRequest)
						return
					}
					z, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
					if err != nil {
						t.Errorf("uploaded ZIP: %v", err)
						w.WriteHeader(http.StatusBadRequest)
						return
					}
					want := map[string]string{"SKILL.md": manifest, "tools/resolve.py": script}
					for _, entry := range z.File {
						if strings.Contains(entry.Name, `\`) {
							t.Errorf("server rejected backslash: %q", entry.Name)
							w.WriteHeader(http.StatusBadRequest)
							return
						}
						reader, err := entry.Open()
						if err != nil {
							t.Errorf("uploaded entry: %v", err)
							w.WriteHeader(http.StatusBadRequest)
							return
						}
						content, err := io.ReadAll(reader)
						reader.Close()
						expected, exists := want[entry.Name]
						if err != nil || !exists || string(content) != expected {
							t.Errorf("uploaded entry content changed: %q: %v", entry.Name, err)
						}
						delete(want, entry.Name)
					}
					if len(want) != 0 {
						t.Errorf("missing uploaded files: %v", want)
					}
					uploads.Add(1)
				}
				w.Header().Set("ETag", `"1"`)
				w.Header().Set("Content-Type", "application/json")
				_, _ = io.WriteString(w, `{"id":"`+id+`","revision":1,"ownership_type":"user","user":{"id":"owner"}}`)
			}))
			defer server.Close()
			api := New(server.URL, func(context.Context) (string, error) { return "token", nil })
			defer api.Stop()
			file := filepath.Join(t.TempDir(), "windows-skill.zip")
			if err := os.WriteFile(file, buffer.Bytes(), 0600); err != nil {
				t.Fatal(err)
			}
			resourceID, etag := "", ""
			if replace {
				resourceID, etag = id, `"1"`
			}
			detail, err := NewResourceClient(api, "owner").ImportSkill(context.Background(), file, resourceID, etag)
			if err != nil {
				t.Fatal(err)
			}
			if uploads.Load() != 1 || detail.Resource["id"] != id {
				t.Fatalf("upload result: %d, %#v", uploads.Load(), detail)
			}
		})
	}
}
