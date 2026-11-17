// [INPUT]: 依赖知识库 HTTP 替身、真实账号取图与资源图片缓存。
// [OUTPUT]: 验证版本更新、移除、撤权、磁盘复用、账号隔离及错误图片和路径拒绝。
// [POS]: 知识库图标读取的端到端缓存回归，不访问真实服务端。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package sync

import (
	"encoding/json"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
)

const imageKnowledgeID = "10000000-0000-4000-8000-000000000014"
const imageKnowledgePath = "/api/v1/kb/" + imageKnowledgeID

func TestKnowledgeImageChecksCurrentAccessBeforeUsingVersionedCache(t *testing.T) {
	type state struct {
		path   string
		status int
	}
	var current atomic.Value
	current.Store(state{path: imageKnowledgePath + "/avatar?v=first"})
	var details, images atomic.Int32
	api := packageAPI(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == imageKnowledgePath {
			details.Add(1)
			value := current.Load().(state)
			if value.status != 0 {
				w.WriteHeader(value.status)
				return
			}
			w.Header().Set("ETag", `"1"`)
			_ = json.NewEncoder(w).Encode(map[string]any{"id": imageKnowledgeID, "revision": 1, "avatar_path": value.path})
			return
		}
		if r.URL.Path == imageKnowledgePath+"/avatar" {
			images.Add(1)
			_, _ = w.Write(tinyPNG)
			return
		}
		t.Errorf("unexpected request: %s", r.URL.Path)
		w.WriteHeader(http.StatusNotFound)
	})
	profile := t.TempDir()
	r := managedResources(t, profile, api)
	for range 2 {
		image, err := r.KnowledgeImage(t.Context(), imageKnowledgeID)
		if err != nil || image["path"] != imageKnowledgePath+"/avatar?v=first" || !strings.HasPrefix(image["dataUrl"].(string), "data:image/png;base64,") {
			t.Fatalf("image=%v err=%v", image, err)
		}
	}
	if images.Load() != 1 || details.Load() != 2 {
		t.Fatalf("image cache skipped current access check: details=%d images=%d", details.Load(), images.Load())
	}
	current.Store(state{path: imageKnowledgePath + "/avatar?v=second"})
	image, err := r.KnowledgeImage(t.Context(), imageKnowledgeID)
	if err != nil || image["path"] != imageKnowledgePath+"/avatar?v=second" || images.Load() != 2 {
		t.Fatalf("new version reused old image: image=%v err=%v requests=%d", image, err, images.Load())
	}
	for _, value := range []state{{}, {status: http.StatusForbidden}, {status: http.StatusNotFound}} {
		current.Store(value)
		if _, err := r.KnowledgeImage(t.Context(), imageKnowledgeID); err == nil {
			t.Fatal("removed or inaccessible image reused the cache")
		}
	}
	current.Store(state{path: imageKnowledgePath + "/avatar?v=second"})
	fresh := managedResources(t, profile, api)
	if _, err := fresh.KnowledgeImage(t.Context(), imageKnowledgeID); err != nil || images.Load() != 2 {
		t.Fatalf("versioned disk cache not reused: err=%v requests=%d", err, images.Load())
	}
	otherAccount := managedResources(t, t.TempDir(), api)
	if _, err := otherAccount.KnowledgeImage(t.Context(), imageKnowledgeID); err != nil || images.Load() != 3 {
		t.Fatalf("account profiles shared an image cache: err=%v requests=%d", err, images.Load())
	}
	before := details.Load()
	r.Stop()
	if _, err := r.KnowledgeImage(t.Context(), imageKnowledgeID); err == nil || details.Load() != before {
		t.Fatal("stopped image reader reached server")
	}
}

func TestKnowledgeImageRejectsUnexpectedPathsAndInvalidBodies(t *testing.T) {
	for _, tc := range []struct {
		name, path, body string
		redirect         bool
		wantImages       int32
	}{
		{name: "missing path"},
		{name: "external path", path: "https://example.test/icon.png"},
		{name: "protocol relative path", path: "//example.test/icon.png"},
		{name: "admin path", path: "/api/admin/v1/kb/" + imageKnowledgeID + "/avatar"},
		{name: "other knowledge base", path: "/api/v1/kb/other/avatar"},
		{name: "wrong endpoint", path: imageKnowledgePath + "/documents"},
		{name: "invalid image", path: imageKnowledgePath + "/avatar?v=bad", body: "<html>login</html>", wantImages: 1},
		{name: "oversized image", path: imageKnowledgePath + "/avatar?v=large", body: strings.Repeat("x", maxImageBytes+1), wantImages: 1},
		{name: "redirect", path: imageKnowledgePath + "/avatar?v=redirect", redirect: true, wantImages: 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var images atomic.Int32
			api := packageAPI(t, func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == imageKnowledgePath {
					w.Header().Set("ETag", `"1"`)
					_ = json.NewEncoder(w).Encode(map[string]any{"id": imageKnowledgeID, "revision": 1, "avatar_path": tc.path})
					return
				}
				images.Add(1)
				if r.URL.Path != imageKnowledgePath+"/avatar" {
					t.Errorf("unexpected image request: %s", r.URL.Path)
				}
				if tc.redirect {
					http.Redirect(w, r, "/unexpected", http.StatusFound)
					return
				}
				_, _ = w.Write([]byte(tc.body))
			})
			r := managedResources(t, t.TempDir(), api)
			if _, err := r.KnowledgeImage(t.Context(), imageKnowledgeID); err == nil {
				t.Fatal("invalid knowledge image accepted")
			}
			if images.Load() != tc.wantImages {
				t.Fatalf("images=%d want=%d", images.Load(), tc.wantImages)
			}
		})
	}
}
