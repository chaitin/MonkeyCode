// [INPUT]: 依赖选定服务端地址、内置产品 CA 与 Go 默认 HTTP 传输。
// [OUTPUT]: 提供 Install，仅服务端同源请求启用 CA；NewClient 为本机 MCP 创建独立客户端。
// [POS]: 命令网络边界；其他地址和本机 MCP 默认保留系统验证，代理不继承产品 CA。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package serverhttp

import (
	"crypto/tls"
	"errors"
	"net/http"
	"net/url"
	"strings"
)

type serverTransport struct {
	base   *http.Transport
	server *caHostnameTransport
	origin string
}

func (transport *serverTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	if transport.origin != "" && httpsOrigin(request.URL) == transport.origin {
		return transport.server.RoundTrip(request)
	}
	return transport.base.RoundTrip(request)
}

func (transport *serverTransport) CloseIdleConnections() {
	transport.server.CloseIdleConnections()
	transport.base.CloseIdleConnections()
}

// Install 在启动网络协程前绑定服务端；每次请求（含重定向）核对完整 HTTPS 源。
func Install(serverURL string) (func(), error) {
	base, ok := http.DefaultTransport.(*http.Transport)
	if !ok {
		return nil, errors.New("server HTTP transport is already configured")
	}
	transport, err := WithServerCA(base, serverURL, Certificates())
	if err != nil {
		return nil, err
	}
	http.DefaultTransport = transport
	return func() { http.DefaultTransport = base; (&http.Client{Transport: transport}).CloseIdleConnections() }, nil
}

// WithServerCA 保留原传输和系统根；仅绑定的 HTTPS 源可验证附加 CA。
func WithServerCA(base *http.Transport, serverURL, caPEM string) (http.RoundTripper, error) {
	target, err := url.Parse(strings.TrimSpace(serverURL))
	if err != nil {
		return nil, err
	}
	next := base.Clone()
	if next.TLSClientConfig == nil {
		next.TLSClientConfig = &tls.Config{}
	}
	next.TLSClientConfig.InsecureSkipVerify = false
	compatible, err := withCAHostnameFallback(next, caPEM)
	if err != nil {
		return nil, err
	}
	return &serverTransport{base: base, server: compatible.(*caHostnameTransport), origin: httpsOrigin(target)}, nil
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
