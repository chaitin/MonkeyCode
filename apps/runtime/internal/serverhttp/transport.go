// [INPUT]: 依赖选定服务端地址、内置产品 CA、宿主解析结果与 Go 默认 HTTP 传输。
// [OUTPUT]: 提供 Install 与 InstallWithTLSLog，仅服务端同源请求启用 CA 与宿主解析出的地址；NewClient 为本机 MCP 创建独立客户端。
// [POS]: 命令网络边界；其他地址和本机 MCP 默认保留系统验证，代理不继承产品 CA。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package serverhttp

import (
	"crypto/tls"
	"errors"
	"net/http"
	"net/url"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/hostaddr"
)

// serverTransport 只把服务端这一台主机交给带产品 CA 的传输；别的来源沿用原传输。
// plain 是加了宿主地址兜底的克隆：HTTP 服务端不涉及 CA，但仍需要绕过失效的系统解析器。
type serverTransport struct {
	base, plain *http.Transport
	server      *caHostnameTransport
	host        string
	origin      string
}

func (transport *serverTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	if transport.host != "" && strings.EqualFold(request.URL.Hostname(), transport.host) {
		if transport.origin != "" && httpsOrigin(request.URL) == transport.origin {
			return transport.server.RoundTrip(request)
		}
		return transport.plain.RoundTrip(request)
	}
	return transport.base.RoundTrip(request)
}

func (transport *serverTransport) CloseIdleConnections() {
	transport.server.CloseIdleConnections()
	transport.plain.CloseIdleConnections()
	transport.base.CloseIdleConnections()
}

// Install 在启动网络协程前绑定服务端；每次请求（含重定向）核对完整 HTTPS 源。
func Install(serverURL string) (func(), error) {
	return InstallWithTLSLog(serverURL, nil)
}

// InstallWithTLSLog 为登录命令记录证书到达验证器及验链完成的时刻。
func InstallWithTLSLog(serverURL string, logf func(string, ...any)) (func(), error) {
	base, ok := http.DefaultTransport.(*http.Transport)
	if !ok {
		return nil, errors.New("server HTTP transport is already configured")
	}
	transport, err := newServerTransport(base, serverURL, Certificates(), logf)
	if err != nil {
		return nil, err
	}
	http.DefaultTransport = transport
	return func() { http.DefaultTransport = base; (&http.Client{Transport: transport}).CloseIdleConnections() }, nil
}

// WithServerCA 保留原传输和系统根；仅绑定的 HTTPS 源可验证附加 CA。
func WithServerCA(base *http.Transport, serverURL, caPEM string) (http.RoundTripper, error) {
	return newServerTransport(base, serverURL, caPEM, nil)
}

func newServerTransport(base *http.Transport, serverURL, caPEM string, logf func(string, ...any)) (http.RoundTripper, error) {
	target, err := url.Parse(strings.TrimSpace(serverURL))
	if err != nil {
		return nil, err
	}
	next := base.Clone()
	if next.TLSClientConfig == nil {
		next.TLSClientConfig = &tls.Config{}
	}
	next.TLSClientConfig.InsecureSkipVerify = false
	// 宿主解析过的服务端地址只覆盖这台主机：列表为空时完全是原来的拨号行为。
	if addresses := hostaddr.Lookup(target.Hostname()); len(addresses) > 0 {
		next.DialContext = hostaddr.Dial(next.DialContext, target.Hostname(), addresses)
	}
	server, err := newServerTLSTransport(next, target.Hostname(), caPEM)
	if err != nil {
		return nil, err
	}
	server.logf = logf
	return &serverTransport{base: base, plain: next, server: server, host: target.Hostname(), origin: httpsOrigin(target)}, nil
}

// NewClient 不继承服务端 CA；与 OMA 本机 MCP 一致，仅显式 insecure 关闭校验。
func NewClient(insecure bool) (*http.Client, error) {
	var base *http.Transport
	switch transport := http.DefaultTransport.(type) {
	case *http.Transport:
		base = transport
	case *serverTransport:
		base = transport.base
	default:
		return nil, errors.New("cannot configure TLS for custom HTTP transport")
	}
	transport := base.Clone()
	if transport.TLSClientConfig == nil {
		transport.TLSClientConfig = &tls.Config{}
	}
	transport.TLSClientConfig.InsecureSkipVerify = insecure
	return &http.Client{Transport: transport}, nil
}
