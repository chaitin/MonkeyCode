// [INPUT]: 依赖真实知识库客户端、有效 PNG、HTTP 替身及原 ETag。
// [OUTPUT]: 验证创建、更换、保留、multipart 字节、版本与权限、失败不重放和坏图片零请求。
// [POS]: 知识库图标上传契约回归；不访问真实账号或对象存储。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/google/uuid"
)

func TestKnowledgeAvatarSavePreservesMetadataAndRevision(t *testing.T) {
	for _, editing := range []bool{false, true} {
		for _, withAvatar := range []bool{false, true} {
			t.Run(map[bool]string{false: "create", true: "edit"}[editing]+map[bool]string{false: " JSON", true: " multipart"}[withAvatar], func(t *testing.T) {
				id, user := uuid.NewString(), uuid.NewString()
				avatar := avatarPNG(t)
				wantImage, _ := base64.StdEncoding.DecodeString(strings.SplitN(avatar, ",", 2)[1])
				input := map[string]any{"name": "个人资料", "description": "保留\n原始简介"}
				if withAvatar {
					input["avatar"] = avatar
				}
				before, _ := json.Marshal(input)
				gets, writes := 0, 0
				server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					if r.Header.Get("Authorization") != "Bearer oauth" {
						t.Error("missing account credentials")
					}
					if r.Method == http.MethodGet {
						gets++
						w.Header().Set("ETag", `"7"`)
						_ = json.NewEncoder(w).Encode(map[string]any{"id": id, "revision": 7, "permissions": map[string]any{"can_manage_knowledge_base": true}})
						return
					}
					writes++
					wantPath, wantMethod := "/api/v1/kb", http.MethodPost
					if editing {
						wantPath, wantMethod = wantPath+"/"+id, http.MethodPut
						if r.Header.Get("If-Match") != `"3"` {
							t.Errorf("original version lost: %q", r.Header.Get("If-Match"))
						}
					} else if r.Header.Get("If-Match") != "" {
						t.Error("create must not carry a version")
					}
					if r.URL.Path != wantPath || r.Method != wantMethod {
						t.Errorf("unexpected mutation %s %s", r.Method, r.URL.Path)
					}
					var metadata map[string]any
					if withAvatar {
						if err := r.ParseMultipartForm(1 << 20); err != nil {
							t.Error(err)
							w.WriteHeader(400)
							return
						}
						defer r.MultipartForm.RemoveAll()
						if err := json.Unmarshal([]byte(r.FormValue("metadata")), &metadata); err != nil {
							t.Error(err)
						}
						file, header, err := r.FormFile("avatar")
						if err != nil {
							t.Error(err)
							return
						}
						defer file.Close()
						data, err := io.ReadAll(file)
						if err != nil || !bytes.Equal(data, wantImage) || header.Header.Get("Content-Type") != "image/png" || len(r.MultipartForm.File["avatar"]) != 1 {
							t.Error("avatar part changed")
						}
					} else {
						if r.Header.Get("Content-Type") != "application/json" {
							t.Error("unchanged avatar must keep JSON save")
						}
						_ = json.NewDecoder(r.Body).Decode(&metadata)
					}
					if !reflect.DeepEqual(metadata, map[string]any{"name": input["name"], "description": input["description"]}) {
						t.Errorf("metadata changed: %#v", metadata)
					}
					w.Header().Set("ETag", `"8"`)
					_ = json.NewEncoder(w).Encode(map[string]any{"id": id, "revision": 8, "avatar_path": "/api/v1/kb/" + id + "/avatar?v=new"})
				}))
				defer server.Close()
				api := New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
				defer api.Stop()
				params := map[string]any{"input": input}
				if editing {
					params["id"], params["etag"] = id, `"3"`
				}
				result, err := NewResourceClient(api, user).Knowledge(t.Context(), "save", params)
				after, _ := json.Marshal(input)
				if err != nil || writes != 1 || gets != map[bool]int{false: 0, true: 1}[editing] || !bytes.Equal(before, after) {
					t.Fatalf("result=%v err=%v gets=%d writes=%d input changed=%v", result, err, gets, writes, !bytes.Equal(before, after))
				}
				if result.(*ResourceDetail).ETag != `"8"` || result.(*ResourceDetail).Resource["avatar_path"] == nil {
					t.Fatal("save lost version or avatar path")
				}
			})
		}
	}
}

func TestKnowledgeAvatarRejectsInvalidInputBeforeHTTP(t *testing.T) {
	requests := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { requests++; w.WriteHeader(500) }))
	defer server.Close()
	api := New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
	defer api.Stop()
	client := NewResourceClient(api, uuid.NewString())
	for _, avatar := range []any{nil, false, "", "https://other.test/avatar.png", "data:image/svg+xml;base64,PHN2Zy8+", "data:image/png;base64,broken", strings.Replace(avatarPNG(t), "image/png", "image/jpeg", 1), "data:image/png;base64," + strings.Repeat("a", base64.StdEncoding.EncodedLen(expertAvatarMaxBytes)+4)} {
		_, err := client.Knowledge(t.Context(), "save", map[string]any{"input": map[string]any{"name": "资料", "description": "", "avatar": avatar}})
		if err == nil || !strings.HasPrefix(err.Error(), "kb_avatar_") {
			t.Fatalf("avatar=%T err=%v", avatar, err)
		}
	}
	if requests != 0 {
		t.Fatal("invalid image reached HTTP")
	}
}

func TestKnowledgeAvatarPermissionAndFailuresNeverReplay(t *testing.T) {
	for _, status := range []int{http.StatusForbidden, http.StatusBadRequest, http.StatusPreconditionFailed, http.StatusServiceUnavailable} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			id := uuid.NewString()
			writes := 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method == http.MethodGet {
					w.Header().Set("ETag", `"1"`)
					_ = json.NewEncoder(w).Encode(map[string]any{"id": id, "revision": 1, "permissions": map[string]any{"can_manage_knowledge_base": status != http.StatusForbidden}})
					return
				}
				writes++
				w.WriteHeader(status)
			}))
			defer server.Close()
			api := New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
			defer api.Stop()
			_, err := NewResourceClient(api, uuid.NewString()).Knowledge(t.Context(), "save", map[string]any{"id": id, "etag": `"1"`, "input": map[string]any{"name": "资料", "description": "", "avatar": avatarPNG(t)}})
			wantWrites := 1
			if status == http.StatusForbidden {
				wantWrites = 0
			}
			if err == nil || writes != wantWrites {
				t.Fatalf("err=%v writes=%d want=%d", err, writes, wantWrites)
			}
		})
	}
}
