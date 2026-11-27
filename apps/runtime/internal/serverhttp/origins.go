// [INPUT]: 依赖最近一次目标握手的验链结果、成功响应的对端证书与 HTTPS 地址。
// [OUTPUT]: 提供 UsesProductCA，查询当前进程已验证的同源产品证书。
// [POS]: 将 runtime 的证书验证结果用于引擎参数选择；不探测网络，不向引擎传递 CA。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package serverhttp

import (
	"crypto/x509"
	"net"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"
)

type verifiedOrigin struct {
	mu      sync.Mutex
	peers   []*x509.Certificate
	expires time.Time
	used    bool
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
	if transport.verified.used && !transport.now().Before(transport.verified.expires) {
		transport.verified.used = false
	}
	return transport.verified.used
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

// 每个传输只负责一个来源。握手失败或改用系统信任时清除旧证书。
func (verified *verifiedOrigin) handshake(peers, chain []*x509.Certificate) {
	var expires time.Time
	for _, certificate := range chain {
		if expires.IsZero() || certificate.NotAfter.Before(expires) {
			expires = certificate.NotAfter
		}
	}
	verified.mu.Lock()
	defer verified.mu.Unlock()
	if !slices.Equal(verified.peers, peers) {
		verified.used = false
	}
	verified.peers, verified.expires = peers, expires
}

// 只确认与最近一次验证相符的响应。旧连接的迟到响应不能恢复已撤销的记录。
func (verified *verifiedOrigin) served(peers []*x509.Certificate) {
	verified.mu.Lock()
	defer verified.mu.Unlock()
	if len(verified.peers) > 0 && slices.Equal(verified.peers, peers) {
		verified.used = true
	}
}
