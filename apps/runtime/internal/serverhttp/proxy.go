// [INPUT]: 依赖 HTTP CONNECT、原传输的代理选择、拨号器和标准 TLS 配置。
// [OUTPUT]: 交付每个请求已选的代理地址，对 HTTPS 代理独立执行标准证书校验。
// [POS]: 代理 TLS 与目标 TLS 分层；CONNECT、代理认证及隧道仍由 net/http 执行。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package serverhttp

import (
	"context"
	"crypto/tls"
	"net"
	"net/http"
	"net/url"
)

type requestProxyKey struct{}

func withRequestProxy(request *http.Request, proxy *url.URL) *http.Request {
	return request.WithContext(context.WithValue(request.Context(), requestProxyKey{}, proxy))
}

func requestProxy(request *http.Request) (*url.URL, error) {
	proxy, _ := request.Context().Value(requestProxyKey{}).(*url.URL)
	return proxy, nil
}

func httpsProxyTransport(standard, compatible *http.Transport) *http.Transport {
	transport := compatible.Clone()
	transport.Proxy = func(request *http.Request) (*url.URL, error) {
		proxy := *request.Context().Value(requestProxyKey{}).(*url.URL)
		// 外层 TLS 在 DialContext 完成；net/http 继续负责 HTTP CONNECT。
		if proxy.Port() == "" {
			proxy.Host = net.JoinHostPort(proxy.Hostname(), "443")
		}
		proxy.Scheme = "http"
		return &proxy, nil
	}
	transport.DialContext = func(ctx context.Context, network, address string) (net.Conn, error) {
		dial := standard.DialContext
		if dial == nil {
			dial = (&net.Dialer{}).DialContext
			if standard.Dial != nil {
				dial = func(_ context.Context, network, address string) (net.Conn, error) {
					return standard.Dial(network, address)
				}
			}
		}
		connection, err := dial(ctx, network, address)
		if err != nil {
			return nil, err
		}
		proxy := ctx.Value(requestProxyKey{}).(*url.URL)
		configuration := &tls.Config{}
		if standard.TLSClientConfig != nil {
			configuration = standard.TLSClientConfig.Clone()
		}
		configuration.ServerName = proxy.Hostname()
		configuration.NextProtos = []string{"http/1.1"}
		secured := tls.Client(connection, configuration)
		if standard.TLSHandshakeTimeout > 0 {
			var cancel context.CancelFunc
			ctx, cancel = context.WithTimeout(ctx, standard.TLSHandshakeTimeout)
			defer cancel()
		}
		if err := secured.HandshakeContext(ctx); err != nil {
			_ = secured.Close()
			return nil, err
		}
		return secured, nil
	}
	if standard.GetProxyConnectHeader != nil {
		transport.GetProxyConnectHeader = func(ctx context.Context, _ *url.URL, target string) (http.Header, error) {
			return standard.GetProxyConnectHeader(ctx, ctx.Value(requestProxyKey{}).(*url.URL), target)
		}
	}
	if standard.OnProxyConnectResponse != nil {
		transport.OnProxyConnectResponse = func(ctx context.Context, _ *url.URL, request *http.Request, response *http.Response) error {
			return standard.OnProxyConnectResponse(ctx, ctx.Value(requestProxyKey{}).(*url.URL), request, response)
		}
	}
	return transport
}
