// [INPUT]: 依赖真实本机 HTTP 入口、可信能力转发和原始二进制请求。
// [OUTPUT]: 验证媒体字节、CORS 与鉴权，上传头只在设计二进制路径放行。
// [POS]: 代理回归；不得改变 Agent 会话头或 JSON 工具与通知通道。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package httpserver

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestDesignBinaryUploadProxyIsScopedAndAuthenticated(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if r.Header.Get("Authorization") != "Bearer provider-secret" || r.Header.Get("Origin") != "" || r.Header.Get("Cookie") != "" {
			t.Error("provider credentials or browser headers changed")
		}
		_ = json.NewEncoder(w).Encode(map[string]string{"bytes": hex.EncodeToString(body), "session": r.Header.Get("X-MonkeyAI-Session-ID"), "upload": r.Header.Get("X-MonkeyAI-Upload-ID"), "offset": r.Header.Get("X-MonkeyAI-Upload-Offset")})
	}))
	defer upstream.Close()
	server, err := Start(Options{Token: "local-secret", Origins: []string{"app://monkeyai"}, Capability: func(name string) http.Handler {
		headers := map[string]string{"Authorization": "Bearer provider-secret"}
		if name == "monkeyai-canvas" {
			headers["X-MonkeyAI-Session-ID"] = "provider-session"
		}
		return ProxyCapability(CapabilityTarget{URL: upstream.URL, Headers: headers})
	}})
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close()
	base := fmt.Sprintf("http://127.0.0.1:%d", server.Port)
	body := []byte{0, 128, 255, 10}
	for _, tc := range []struct{ name, kind, session, upload string }{
		{"monkeyai-design", "application/octet-stream", "s", "u"},
		{"monkeyai-design", "application/json", "", ""},
		{"monkeyai-canvas", "application/octet-stream", "provider-session", ""},
		{"monkeyai-media", "application/octet-stream", "", ""},
	} {
		t.Run(tc.name+tc.kind, func(t *testing.T) {
			req, _ := http.NewRequest(http.MethodPost, base+"/cap/"+tc.name+"/mcp", bytes.NewReader(body))
			req.Header.Set("Authorization", "Bearer local-secret")
			req.Header.Set("Origin", "app://monkeyai")
			req.Header.Set("Cookie", "private-cookie")
			req.Header.Set("Content-Type", tc.kind)
			req.Header.Set("X-MonkeyAI-Session-ID", "s")
			req.Header.Set("X-MonkeyAI-Upload-ID", "u")
			req.Header.Set("X-MonkeyAI-Upload-Offset", "0")
			response, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			defer response.Body.Close()
			var got map[string]string
			if err := json.NewDecoder(response.Body).Decode(&got); err != nil {
				t.Fatal(err)
			}
			if got["bytes"] != hex.EncodeToString(body) || got["session"] != tc.session || got["upload"] != tc.upload {
				t.Fatalf("proxy changed body or header isolation: %v", got)
			}
			if (got["offset"] == "0") != (tc.upload != "") {
				t.Fatalf("offset isolation: %v", got)
			}
		})
	}
	for _, tc := range []struct {
		token, origin string
		status        int
	}{
		{"", "app://monkeyai", 401}, {"local-secret", "https://untrusted.test", 403},
	} {
		req, _ := http.NewRequest(http.MethodPost, base+"/cap/monkeyai-design/mcp", bytes.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+tc.token)
		req.Header.Set("Origin", tc.origin)
		response, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		response.Body.Close()
		if response.StatusCode != tc.status {
			t.Fatalf("unauthorized upload: %d", response.StatusCode)
		}
	}
	req, _ := http.NewRequest(http.MethodOptions, base+"/cap/monkeyai-design/mcp", nil)
	req.Header.Set("Origin", "app://monkeyai")
	response, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	for _, name := range []string{"x-monkeyai-session-id", "x-monkeyai-upload-id", "x-monkeyai-upload-offset"} {
		if !strings.Contains(response.Header.Get("Access-Control-Allow-Headers"), name) {
			t.Fatalf("missing preflight header: %s", name)
		}
	}
}
