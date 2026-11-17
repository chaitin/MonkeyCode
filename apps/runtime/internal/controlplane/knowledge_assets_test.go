// [INPUT]: 依赖真实 HTTP 图片响应、账号 OAuth 和知识库资源读取入口。
// [OUTPUT]: 验证原图字节、逐次验权、路径限制、大小预算、内容类型及跳转拒绝。
// [POS]: 正文图片账号读取回归，不使用会话 MCP 或头像缓存。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"bytes"
	"context"
	"encoding/base64"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
)

func TestKnowledgeAssetAccountReadAndRevocation(t *testing.T) {
	id, name := uuid.NewString(), strings.Repeat("a", 64)+".png"
	path := "/api/kb/" + id + "/assets/" + name
	// 超过头像预算的正文图片，验证完整载荷而非服务端图片解码。
	png := make([]byte, 3<<20)
	copy(png, []byte("\x89PNG\r\n\x1a\n"))
	var denied atomic.Bool
	var reads atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reads.Add(1)
		if r.Method != http.MethodGet || r.URL.RequestURI() != path || r.Header.Get("Authorization") != "Bearer account-oauth" {
			t.Error("image read changed account or path", r.URL)
		}
		if denied.Load() {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		_, _ = w.Write(png)
	}))
	defer server.Close()
	api := New(server.URL, func(context.Context) (string, error) { return "account-oauth", nil })
	defer api.Stop()
	client := NewResourceClient(api, "owner")
	params := map[string]any{"id": id, "name": name}
	result, err := client.Knowledge(t.Context(), "assets/get", params)
	if err != nil {
		t.Fatal(err)
	}
	image := result.(map[string]any)
	dataURL, _ := image["dataUrl"].(string)
	data, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(dataURL, "data:image/png;base64,"))
	if err != nil || !bytes.Equal(data, png) || image["path"] != path {
		t.Fatal("image receipt changed", err)
	}
	denied.Store(true)
	if _, err := client.Knowledge(t.Context(), "assets/get", params); !IsStatus(err, http.StatusForbidden) || reads.Load() != 2 {
		t.Fatal("revoked image returned from cache", err, reads.Load())
	}
	for _, bad := range []map[string]any{
		{"id": "../other", "name": name}, {"id": "", "name": name},
		{"id": id, "name": "../" + name}, {"id": id, "name": name + "?token=x"},
		{"id": id, "name": "https://other.invalid/" + name}, {"id": id, "name": strings.Repeat("b", 64) + ".svg"},
		{"id": id, "name": name + "/extra"}, {"id": id, "name": nil},
	} {
		if _, err := client.Knowledge(t.Context(), "assets/get", bad); err == nil {
			t.Fatal("unsafe image path accepted", bad)
		}
	}
	if reads.Load() != 2 {
		t.Fatal("unsafe input reached server")
	}
}

func TestKnowledgeAssetRejectsInvalidBodiesAndRedirects(t *testing.T) {
	var redirects atomic.Int32
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { redirects.Add(1) }))
	defer other.Close()
	for _, kind := range []string{"empty", "html", "oversized", "redirect"} {
		t.Run(kind, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch kind {
				case "html":
					w.Header().Set("Content-Type", "image/png")
					_, _ = w.Write([]byte("<!doctype html><h1>login</h1>"))
				case "oversized":
					w.Header().Set("Content-Length", fmt.Sprint(knowledgeAssetMaxBytes+1))
				case "redirect":
					http.Redirect(w, r, other.URL, http.StatusFound)
				}
			}))
			defer server.Close()
			api := New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
			defer api.Stop()
			client := NewResourceClient(api, "owner")
			if _, err := client.Knowledge(t.Context(), "assets/get", map[string]any{"id": uuid.NewString(), "name": strings.Repeat("a", 64) + ".png"}); err == nil {
				t.Fatal("invalid image accepted", kind)
			}
		})
	}
	if redirects.Load() != 0 {
		t.Fatal("image request followed redirect")
	}
}
