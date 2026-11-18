// [INPUT]: 真实本机 HTTP 入口与宿主凭据。
// [OUTPUT]: 验证旧成果 MCP 路由已移除，Host 和 Origin 防护继续生效。
// [POS]: 不连接第三方服务或执行引擎。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package httpserver

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
)

func TestDeliveryMCPRouteIsRemoved(t *testing.T) {
	server, err := Start(Options{Token: "host-secret", Origins: []string{"app://monkeyai"}})
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close()
	base := fmt.Sprintf("http://127.0.0.1:%d", server.Port)
	for _, c := range []struct {
		auth, origin, host string
		status             int
	}{
		{"", "", "", 401},
		{"Bearer host-secret", "", "", 404},
		{"Bearer host-secret", "https://untrusted.invalid", "", 403},
		{"Bearer host-secret", "", "untrusted.invalid", 403},
		{"Bearer host-secret", "app://monkeyai", "", 404},
	} {
		req, _ := http.NewRequest(http.MethodPost, base+"/deliverables/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`))
		req.Header.Set("Authorization", c.auth)
		if c.origin != "" {
			req.Header.Set("Origin", c.origin)
		}
		if c.host != "" {
			req.Host = c.host
		}
		response, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_ = response.Body.Close()
		if response.StatusCode != c.status {
			t.Fatalf("状态 %d，预期 %d", response.StatusCode, c.status)
		}
	}
}
