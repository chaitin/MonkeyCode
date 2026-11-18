// [INPUT]: 真实本机 HTTP 入口和独立交付网关。
// [OUTPUT]: 验证 Host、Origin、宿主 token 与会话交付 token 严格隔离。
// [POS]: 不连接第三方服务或执行引擎。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package httpserver

import (
	"context"
	"fmt"
	"github.com/chaitin/MonkeyAI/runtime/internal/delivery"
	"net/http"
	"strings"
	"testing"
)

func TestDeliveryRouteKeepsHostOriginAndScopeIsolation(t *testing.T) {
	gateway := delivery.New(func(context.Context, string, delivery.Meta, delivery.Request, string) (any, error) { return nil, nil })
	server, err := Start(Options{Token: "host-secret", Origins: []string{"app://monkeyai"}, Deliveries: gateway})
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close()
	base := fmt.Sprintf("http://127.0.0.1:%d", server.Port)
	gateway.Attach(base)
	scope := gateway.Bind("s")
	for _, c := range []struct {
		auth, origin, host string
		status             int
	}{
		{"Bearer host-secret", "", "", 401}, {scope.Headers["Authorization"], "https://untrusted.invalid", "", 403},
		{scope.Headers["Authorization"], "", "untrusted.invalid", 403}, {scope.Headers["Authorization"], "app://monkeyai", "", 200},
	} {
		req, _ := http.NewRequest(http.MethodPost, base+delivery.Path, strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"ping"}`))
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
