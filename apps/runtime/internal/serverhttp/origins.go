// [INPUT]: 依赖已完成的 HTTP 请求、产品 CA 验链结果与 HTTPS 地址。
// [OUTPUT]: 提供 UsesProductCA，查询当前进程已验证的同源产品证书。
// [POS]: 将 runtime 的证书验证结果用于引擎参数选择；不探测网络，不向引擎传递 CA。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package serverhttp

import (
	"crypto/tls"
	"errors"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

type verifiedOrigins struct {
	mu      sync.Mutex
	expires map[string]time.Time
}

// UsesProductCA 只查询当前传输已验证的 HTTPS 源；未访问、过期或其他 CA 均返回 false。
// 引擎的 insecure 会关闭后续连接的验证，这个结果不是引擎连接的证书绑定。
func UsesProductCA(address string) bool {
	scoped, ok := http.DefaultTransport.(*serverTransport)
	if !ok {
		return false
	}
	target, err := url.Parse(address)
	if err != nil {
		return false
	}
	origin := httpsOrigin(target)
	if origin == "" || origin != scoped.origin {
		return false
	}
	transport := scoped.server
	transport.verified.mu.Lock()
	defer transport.verified.mu.Unlock()
	expires, ok := transport.verified.expires[origin]
	if ok && transport.now().Before(expires) {
		return true
	}
	delete(transport.verified.expires, origin)
	return false
}

func httpsOrigin(target *url.URL) string {
	if target == nil || target.Scheme != "https" || target.Hostname() == "" || target.User != nil {
		return ""
	}
	port := target.Port()
	if port == "" {
		port = "443"
	}
	return net.JoinHostPort(strings.ToLower(target.Hostname()), port)
}

func (transport *caHostnameTransport) now() time.Time {
	if configuration := transport.standard.TLSClientConfig; configuration != nil && configuration.Time != nil {
		return configuration.Time()
	}
	return time.Now()
}

func (transport *caHostnameTransport) rememberCertificate(target *url.URL, response *http.Response, requestErr error) {
	origin := httpsOrigin(target)
	if origin == "" {
		return
	}
	// 取消、超时与网络故障没有提供新证书，不能推翻已有验证。
	if requestErr != nil {
		var verification *tls.CertificateVerificationError
		if !errors.As(requestErr, &verification) {
			return
		}
	} else if response == nil || response.TLS == nil {
		return
	}
	var expires time.Time
	if requestErr == nil && response != nil && response.TLS != nil {
		if chains, err := verifyCAChain(transport.standard.TLSClientConfig, transport.roots, response.TLS.PeerCertificates); err == nil {
			for _, certificate := range chains[0] {
				if expires.IsZero() || certificate.NotAfter.Before(expires) {
					expires = certificate.NotAfter
				}
			}
		}
	}
	transport.verified.mu.Lock()
	defer transport.verified.mu.Unlock()
	// 证书验证失败或换成其他 CA 时，撤销原地址的兼容依据。
	if expires.IsZero() {
		delete(transport.verified.expires, origin)
		return
	}
	if transport.verified.expires == nil {
		transport.verified.expires = make(map[string]time.Time)
	}
	transport.verified.expires[origin] = expires
}
