/**
 * [INPUT]: 依赖 ResourceClient、Windows 路径 ZIP 和 HTTP 替身。
 * [OUTPUT]: 验证新建与替换技能上传规范化 ZIP；本机预检失败零请求，服务端拒绝保留有界原因且不带正文。
 * [POS]: 技能文件读取到控制面 multipart 请求的集成回归测试。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package controlplane

import (
	"archive/zip"
	"bytes"
	"context"
	"errors"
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

func TestSkillUploadPreservesServerReasonWithoutResponseBody(t *testing.T) {
	const manifest = "---\nname: tiny\ndescription: Tiny skill\n---\n# Tiny\n"
	var buffer bytes.Buffer
	archive := zip.NewWriter(&buffer)
	file, err := archive.Create("SKILL.md")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := io.WriteString(file, manifest); err != nil {
		t.Fatal(err)
	}
	if err := archive.Close(); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "tiny.zip")
	if err := os.WriteFile(path, buffer.Bytes(), 0600); err != nil {
		t.Fatal(err)
	}
	for _, status := range []int{http.StatusBadRequest, http.StatusRequestEntityTooLarge} {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(status)
			_, _ = io.WriteString(w, `{"error":{"code":"invalid_request","message":"技能包超过 500 个文件","references":{"private":"DO NOT EXPOSE"}},"stack":"DO NOT EXPOSE"}`)
		}))
		api := New(server.URL, func(context.Context) (string, error) { return "token", nil })
		client := NewResourceClient(api, "owner")
		attempts := map[string]func() error{
			"import": func() error { _, err := client.ImportSkill(context.Background(), path, "", ""); return err },
			"create": func() error {
				_, err := client.CreateSkill(context.Background(), "tiny", "Tiny skill", "# Tiny")
				return err
			},
		}
		for name, attempt := range attempts {
			err := attempt()
			if !errors.Is(err, ErrSkillPackageRejected) {
				t.Fatalf("%s with HTTP %d: want ErrSkillPackageRejected, got %v", name, status, err)
			}
			if err.Error() != "skill_package_rejected: 技能包超过 500 个文件" || strings.Contains(err.Error(), "DO NOT EXPOSE") {
				t.Fatalf("%s with HTTP %d lost the reason or exposed response fields: %v", name, status, err)
			}
		}
		api.Stop()
		server.Close()
	}
}

func TestSkillUploadDistinguishesUnknownRejectionAndRequestSize(t *testing.T) {
	for _, tc := range []struct {
		status     int
		body, want string
	}{
		{400, "<html>bad request</html>", "skill_package_rejected"},
		{413, "<html>too large</html>", "skill_upload_too_large"},
		{400, `{"error":{"message":"` + strings.Repeat("明", 220) + `\n细节"}}`, "skill_package_rejected: " + strings.Repeat("明", 200) + "…"},
	} {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(tc.status)
			_, _ = io.WriteString(w, tc.body)
		}))
		api := New(server.URL, func(context.Context) (string, error) { return "token", nil })
		_, err := NewResourceClient(api, "owner").CreateSkill(context.Background(), "tiny", "Description", "Instructions")
		api.Stop()
		server.Close()
		if !errors.Is(err, ErrSkillPackageRejected) || err.Error() != tc.want {
			t.Fatalf("HTTP %d: %v", tc.status, err)
		}
	}
}

func TestSkillReplacementRejectsInvalidEntryBeforeAnyHTTPRequest(t *testing.T) {
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { requests.Add(1); w.WriteHeader(500) }))
	defer server.Close()
	api := New(server.URL, func(context.Context) (string, error) { return "token", nil })
	defer api.Stop()
	client := NewResourceClient(api, "owner")
	for _, tc := range []struct{ manifest, want string }{
		{"---\nname: tiny\ndescription: Description\n---\n" + strings.Repeat("x", 600<<10), "skill_content_too_large"},
		{"---\nname: tiny\n---\n", "skill_import_missing_description"},
	} {
		var buffer bytes.Buffer
		archive := zip.NewWriter(&buffer)
		file, err := archive.Create("SKILL.md")
		if err != nil {
			t.Fatal(err)
		}
		if _, err := io.WriteString(file, tc.manifest); err != nil {
			t.Fatal(err)
		}
		if err := archive.Close(); err != nil {
			t.Fatal(err)
		}
		path := filepath.Join(t.TempDir(), "skill.zip")
		if err := os.WriteFile(path, buffer.Bytes(), 0600); err != nil {
			t.Fatal(err)
		}
		_, err = client.ImportSkill(context.Background(), path, "33333333-3333-4333-8333-333333333333", `"1"`)
		if err == nil || err.Error() != tc.want {
			t.Fatalf("preflight: %v", err)
		}
	}
	if requests.Load() != 0 {
		t.Fatalf("invalid replacement made %d requests", requests.Load())
	}
}
