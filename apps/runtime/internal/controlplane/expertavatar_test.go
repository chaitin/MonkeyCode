// [INPUT]: 真实资源客户端、HTTP 替身与有效 PNG 缩略图。
// [OUTPUT]: 验证头像创建、保留、替换、移除、版本锁和旧服务端零写入。
// [POS]: 专家头像控制面契约回归；确认头像与正文共用一次变更。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/png"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
)

func avatarPNG(t *testing.T) string {
	t.Helper()
	var data bytes.Buffer
	if err := png.Encode(&data, image.NewRGBA(image.Rect(0, 0, 2, 2))); err != nil {
		t.Fatal(err)
	}
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(data.Bytes())
}

func TestExpertAvatarSavesWithResourceAndPreservesPatchSemantics(t *testing.T) {
	const id = "10000000-0000-4000-8000-000000000001"
	for _, action := range []string{"create", "replace", "remove", "unchanged"} {
		t.Run(action, func(t *testing.T) {
			input := map[string]any{"name": "Writer", "prompt": "Write clearly"}
			if action == "create" || action == "replace" {
				input["avatar"] = avatarPNG(t)
			} else if action == "remove" {
				input["avatar"] = nil
			}
			writes, support := 0, 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Authorization") != "Bearer token" {
					t.Error("missing account token")
				}
				if r.URL.Path == "/api/v1/experts/avatar-support" {
					support++
					_, _ = w.Write([]byte(`{"version":1,"available":true}`))
					return
				}
				if r.Method != http.MethodGet {
					writes++
					var body map[string]any
					if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
						t.Error(err)
					}
					if !reflect.DeepEqual(body, input) {
						t.Errorf("body %#v, want %#v", body, input)
					}
					if action != "create" && (r.Method != http.MethodPut || r.Header.Get("If-Match") != `"7"`) {
						t.Error("update lost version lock")
					}
					if action == "create" && (r.Method != http.MethodPost || r.URL.Path != "/api/v1/experts") {
						t.Error("unexpected create request")
					}
				}
				w.Header().Set("ETag", `"8"`)
				_ = json.NewEncoder(w).Encode(map[string]any{"id": id, "revision": 8, "ownership_type": "user", "user": map[string]any{"id": "owner"}})
			}))
			defer server.Close()
			api := New(server.URL, func(context.Context) (string, error) { return "token", nil })
			defer api.Stop()
			resourceID, etag := id, `"7"`
			if action == "create" {
				resourceID, etag = "", ""
			}
			if _, err := NewResourceClient(api, "owner").Save(t.Context(), "expert", input, resourceID, etag); err != nil {
				t.Fatal(err)
			}
			if writes != 1 || (action == "unchanged" && support != 0) || (action != "unchanged" && support != 1) {
				t.Fatalf("writes=%d support=%d", writes, support)
			}
		})
	}
}

func TestExpertAvatarRejectsUnsupportedServerBeforeCreatingResource(t *testing.T) {
	for _, response := range []string{"400", "404", "405", "html", `{"version":2,"available":true}`, `{"version":1,"available":false}`} {
		t.Run(response, func(t *testing.T) {
			writes := 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodGet || r.URL.Path != "/api/v1/experts/avatar-support" {
					writes++
					t.Error("unexpected write")
				}
				switch response {
				case "400":
					w.WriteHeader(http.StatusBadRequest)
					_, _ = w.Write([]byte(`{"error":{"code":"invalid_reference"}}`))
				case "404":
					w.WriteHeader(http.StatusNotFound)
				case "405":
					w.WriteHeader(http.StatusMethodNotAllowed)
				default:
					_, _ = w.Write([]byte(response))
				}
			}))
			defer server.Close()
			api := New(server.URL, func(context.Context) (string, error) { return "token", nil })
			defer api.Stop()
			ctx, attempt := TrackWriteAttempt(t.Context())
			_, err := NewResourceClient(api, "owner").Save(ctx, "expert", map[string]any{"name": "Writer", "prompt": "Write", "avatar": avatarPNG(t)}, "", "")
			if err == nil || !strings.HasPrefix(err.Error(), "expert_avatar_") || writes != 0 || attempt.Sent() {
				t.Fatalf("err=%v writes=%d sent=%v", err, writes, attempt.Sent())
			}
		})
	}
}

func TestExpertAvatarInvalidInputMakesNoRequest(t *testing.T) {
	for _, value := range []any{false, "", "https://example.test/avatar.png", "data:image/svg+xml;base64,PHN2Zy8+", "data:image/png;base64,broken", strings.Replace(avatarPNG(t), "image/png", "image/jpeg", 1), "data:image/png;base64," + strings.Repeat("a", base64.StdEncoding.EncodedLen(expertAvatarMaxBytes)+4)} {
		api := New("http://invalid.test", func(context.Context) (string, error) { t.Error("invalid input requested token"); return "", nil })
		_, err := NewResourceClient(api, "owner").Save(t.Context(), "expert", map[string]any{"name": "Writer", "prompt": "Write", "avatar": value}, "", "")
		api.Stop()
		if err == nil || !strings.HasPrefix(err.Error(), "expert_avatar_") {
			t.Fatalf("unexpected validation: %v", err)
		}
	}
}
