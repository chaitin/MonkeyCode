// [INPUT]: 依赖宿主交付的地址覆盖表、测试 CA 与真实 httptest 服务。
// [OUTPUT]: 验证服务端主机名按覆盖表拨号、HTTP 与 HTTPS 都生效、其他主机不受影响。
// [POS]: 鸿蒙解析兜底的回归；解析器失效时登录仍要能连上服务端。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package serverhttp

import (
	"crypto/tls"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sync/atomic"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/hostaddr"
)

// unresolved 是不存在于任何解析器的主机名：能连通只可能是走了覆盖表。
const unresolved = "runtime-address-override.invalid"

func plainServer(t *testing.T) *httptest.Server {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte("ok"))
	}))
	t.Cleanup(server.Close)
	return server
}

func portOf(t *testing.T, raw string) string {
	t.Helper()
	parsed, err := url.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	return parsed.Port()
}

func get(t *testing.T, raw string) {
	t.Helper()
	response, err := http.Get(raw)
	if err != nil {
		t.Fatalf("GET %s: %v", raw, err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("GET %s: status = %d", raw, response.StatusCode)
	}
}

func TestInstallDialsTheOverriddenAddressOverHTTP(t *testing.T) {
	server := plainServer(t)
	port := portOf(t, server.URL)
	// 覆盖表指向测试服务的回环地址，域名本身解析不到。
	t.Setenv(hostaddr.Env, unresolved+"=127.0.0.1")
	restore, err := Install("http://" + unresolved + ":" + port)
	if err != nil {
		t.Fatal(err)
	}
	defer restore()
	// HTTP 服务端不经过产品 CA 传输，也必须走覆盖地址。
	get(t, "http://"+unresolved+":"+port+"/")
}

func TestInstallLeavesOtherHostsToTheSystemResolver(t *testing.T) {
	server := plainServer(t)
	// 覆盖表只认 unresolved，测试服务的回环地址不在表里，照旧直连。
	t.Setenv(hostaddr.Env, unresolved+"=10.255.255.1")
	restore, err := Install(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	defer restore()
	get(t, server.URL)
}

func TestInstallKeepsTheServerNameForTLS(t *testing.T) {
	// HTTPS 走产品 CA 路径：覆盖只换拨号目标，TLS 的服务器名仍来自请求 URL。
	_, issue := useTestCA(t)
	var serverName atomic.Value
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte("ok"))
	}))
	certificate := issue(unresolved)
	server.TLS = &tls.Config{
		GetCertificate: func(hello *tls.ClientHelloInfo) (*tls.Certificate, error) {
			serverName.Store(hello.ServerName)
			return &certificate, nil
		},
	}
	server.StartTLS()
	t.Cleanup(server.Close)
	port := portOf(t, server.URL)
	t.Setenv(hostaddr.Env, unresolved+"=127.0.0.1")
	restore, err := Install("https://" + unresolved + ":" + port)
	if err != nil {
		t.Fatal(err)
	}
	defer restore()
	get(t, "https://"+unresolved+":"+port+"/")
	// 覆盖把连接拨到 127.0.0.1，SNI 必须还是域名：换成 IP 会让系统根签发的证书校验失败。
	if got := serverName.Load(); got != unresolved {
		t.Fatalf("SNI = %v, want %s", got, unresolved)
	}
}
