// [INPUT]: 依赖真实 HTTPS MCP 服务、探测器与限定服务端的 CA 传输。
// [OUTPUT]: 验证本机 MCP 默认不继承服务端 CA，显式 insecure 在 JSON/SSE 应答生效。
// [POS]: 本机连接测试和引擎配置的 TLS 一致性回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package discovery

import (
	"encoding/pem"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/serverhttp"
)

func TestHTTPProbeHonorsExplicitInsecureWithoutInheritingServerCA(t *testing.T) {
	for _, mode := range []string{"json", "sse"} {
		t.Run(mode, func(t *testing.T) {
			fixture := &mcpFixture{sse: mode == "sse", stop: make(chan struct{})}
			server := httptest.NewUnstartedServer(http.HandlerFunc(fixture.serve))
			server.Config.ErrorLog = log.New(io.Discard, "", 0)
			server.StartTLS()
			t.Cleanup(server.Close)
			t.Cleanup(func() { close(fixture.stop) })
			// 命令已信任同一服务端；本机 MCP 的默认探测仍须与独立 OMA 进程一致。
			base := http.DefaultTransport.(*http.Transport)
			ca := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: server.Certificate().Raw})
			transport, err := serverhttp.WithServerCA(base, server.URL, string(ca))
			if err != nil {
				t.Fatal(err)
			}
			http.DefaultTransport = transport
			t.Cleanup(func() { http.DefaultTransport = base; (&http.Client{Transport: transport}).CloseIdleConnections() })
			response, err := http.Get(server.URL)
			if err != nil {
				t.Fatal(err)
			}
			_ = response.Body.Close()
			config := remote(server.URL+"/mcp", nil)
			expectFailure(t, runProbe(t, config, ProbeOptions{}), "connection_refused")
			config.TLSInsecureSkipVerify = true
			result := runProbe(t, config, ProbeOptions{})
			if result["ok"] != true || len(result["tools"].([]map[string]any)) != 1 {
				t.Fatalf("configured insecure probe failed: %#v", result)
			}
			config.TLSInsecureSkipVerify = false
			expectFailure(t, runProbe(t, config, ProbeOptions{}), "connection_refused")
			strict, err := serverhttp.NewClient(false)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(strict.CloseIdleConnections)
			if response, err := strict.Get(server.URL); err == nil {
				_ = response.Body.Close()
				t.Fatal("insecure probe changed subsequent strict requests")
			}
		})
	}
}
