// [INPUT]: 依赖真实 TLS/WebSocket/yamux 与中转票据。
// [OUTPUT]: 验证大 MCP 命令和既有 PUT 上传经过数据通道；新增设计路由不可用，内部身份不透传。
// [POS]: 正式后端路由契约的本仓可执行夹具，不替代正式服务端验收。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package relayfixture

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
)

func TestDesignDataRoutes(t *testing.T) {
	f := setup(t)
	cfg := f.config(t)
	control := dial(t, cfg)
	waitOnline(t, f, cfg.Hello.MachineID)
	dataCfg := cfg
	dataCfg.Hello.Channel, dataCfg.Hello.Intent = "data", "attach"
	dataCfg.Hello.LeaseEpoch = control.Ready().LeaseEpoch
	data := dial(t, dataCfg)
	received := make(chan http.Header, 4)
	server := &http.Server{ReadHeaderTimeout: time.Second, Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		received <- r.Header.Clone()
		_, _ = io.Copy(w, r.Body)
	})}
	t.Cleanup(func() { _ = server.Close() })
	go func() { _ = server.Serve(data.Streams) }()
	status, body := f.request(t, "POST", "/api/v1/endpoints/"+cfg.Hello.MachineID+"/connections", f.controller, map[string]any{"scopes": []string{access.SessionRead, access.SessionControl, access.FilesRead, access.FilesWrite}})
	if status != 200 {
		t.Fatalf("ticket: %d %s", status, body)
	}
	var ticket struct {
		Token string `json:"ticket"`
		Base  string `json:"http_base"`
	}
	if json.Unmarshal(body, &ticket) != nil {
		t.Fatal("invalid ticket")
	}
	for _, invalid := range []struct{ method, path string }{{"GET", "write/capability"}, {"POST", "write/capability?target=other"}} {
		request, _ := http.NewRequest(invalid.method, ticket.Base+invalid.path, nil)
		request.Header.Set("Authorization", "Bearer "+ticket.Token)
		response, err := f.http.Client().Do(request)
		if err != nil {
			t.Fatal(err)
		}
		_, _ = io.Copy(io.Discard, response.Body)
		response.Body.Close()
		if response.StatusCode != 404 || len(received) != 0 {
			t.Fatal("invalid command route reached target")
		}
	}
	for _, route := range []struct {
		path, mime string
		body       []byte
		upload     bool
	}{
		{"cap/monkeyai-design/mcp", "application/json", bytes.Repeat([]byte(" "), 2<<20), false},
		{"uploads/12345678-1234-1234-1234-123456789012", "application/octet-stream", bytes.Repeat([]byte{0, 255}, 512<<10), true},
		{"cap/monkeyai-design/mcp", "application/json", []byte(`{}`), false},
	} {
		request, _ := http.NewRequest(map[bool]string{true: "PUT", false: "POST"}[route.upload], ticket.Base+route.path, bytes.NewReader(route.body))
		request.Header.Set("Authorization", "Bearer "+ticket.Token)
		request.Header.Set("Content-Type", route.mime)
		request.Header.Set("X-MonkeyAI-Session-ID", "session")
		request.Header.Set("X-MonkeyAI-Upload-ID", "upload")
		request.Header.Set("X-MonkeyAI-Upload-Offset", "0")
		request.Header.Set("X-MonkeyAI-Observer", "spoofed")
		request.Header.Set("Upload-Session-ID", "session")
		request.Header.Set("Upload-Offset", "0")
		response, err := f.http.Client().Do(request)
		if err != nil {
			t.Fatal(err)
		}
		got, err := io.ReadAll(response.Body)
		response.Body.Close()
		if err != nil || response.StatusCode != 200 || !bytes.Equal(got, route.body) {
			t.Fatalf("data route %s: %s %v", route.path, response.Status, err)
		}
		headers := <-received
		if headers.Get("Authorization") != "" || headers.Get("X-MonkeyAI-Observer") != "" || headers.Get(access.Header) == "" {
			t.Fatal("relay identity boundary failed")
		}
		if headers.Get("X-MonkeyAI-Upload-ID") != "" || headers.Get("X-MonkeyAI-Session-ID") != "" || (route.upload && (headers.Get("Upload-Session-ID") != "session" || headers.Get("Upload-Offset") != "0")) {
			t.Fatal("upload header whitelist failed")
		}
	}
}
