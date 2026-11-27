// [INPUT]: 依赖选定服务端主机名、产品 CA、原传输的系统信任与 TLS 回调。
// [OUTPUT]: 在一次握手中先验产品 CA，再按系统信任及主机名验链。登录可记录验链阶段。
// [POS]: 校验当前连接的证书后才发送 HTTP 正文，HTTPS 代理由 proxy.go 独立验链。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package serverhttp

import (
	"cmp"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/fips140"
	"crypto/rsa"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"net/http"
	"slices"
	"time"
)

type caHostnameTransport struct {
	standard, server, proxy *http.Transport
	roots                   *x509.CertPool
	verified                verifiedOrigin
	logf                    func(string, ...any)
}

func newServerTLSTransport(base *http.Transport, hostname, caPEM string) (*caHostnameTransport, error) {
	if base.DialTLS != nil || base.DialTLSContext != nil {
		return nil, errors.New("server certificate verification requires the standard TLS dialer")
	}
	roots := x509.NewCertPool()
	if !roots.AppendCertsFromPEM([]byte(caPEM)) {
		return nil, errors.New("server certificate verification requires valid PEM certificates")
	}
	server := base.Clone()
	transport := &caHostnameTransport{standard: base, server: server, roots: roots}
	config := server.TLSClientConfig
	// 仅此来源用回调执行两套完整验链。net/http 在拨号时复制配置并填入实际服务器名。
	config.InsecureSkipVerify = true
	config.VerifyPeerCertificate = nil
	config.VerifyConnection = func(state tls.ConnectionState) error {
		if err := transport.verifyConnection(state, hostname); err != nil {
			return &tls.CertificateVerificationError{UnverifiedCertificates: state.PeerCertificates, Err: err}
		}
		return nil
	}
	// 每个请求只选择一次代理，代理选择与外层 TLS 策略使用同一结果。
	if base.Proxy != nil {
		server.Proxy = requestProxy
	}
	transport.proxy = httpsProxyTransport(base, server)
	return transport, nil
}

func (transport *caHostnameTransport) verifyConnection(state tls.ConnectionState, hostname string) (verifyErr error) {
	trust := "product"
	if transport.logf != nil {
		started := time.Now()
		transport.logf("oauth login tls: verify_start resumed=%t", state.DidResume)
		defer func() {
			transport.logf("oauth login tls: verify_done trust=%s ok=%t elapsed_ms=%d", trust, verifyErr == nil, time.Since(started).Milliseconds())
		}()
	}
	config := transport.standard.TLSClientConfig
	opts := chainOptions(config, state.PeerCertificates)
	opts.Roots = transport.roots
	chains, err := verifyChain(state.PeerCertificates, opts)
	// 两条信任路径及调用方回调全部完成后，才登记这次握手的结果。
	defer func() {
		if verifyErr == nil && trust == "product" {
			transport.verified.handshake(state.PeerCertificates, chains[0])
		} else {
			transport.verified.handshake(nil, nil)
		}
	}()
	if err != nil {
		trust = "system"
		// IP 不进入 SNI；仍须用受限来源的 IP 验证 SAN。
		opts.DNSName = cmp.Or(config.ServerName, state.ServerName, hostname)
		opts.Roots = config.RootCAs
		if opts.DNSName == "" {
			err = errors.New("missing TLS server name")
		} else {
			chains, err = verifyChain(state.PeerCertificates, opts)
		}
	}
	if err != nil {
		return err
	}
	if config.VerifyPeerCertificate != nil && !state.DidResume {
		raw := make([][]byte, len(state.PeerCertificates))
		for i, certificate := range state.PeerCertificates {
			raw[i] = certificate.Raw
		}
		if err := config.VerifyPeerCertificate(raw, chains); err != nil {
			return err
		}
	}
	if config.VerifyConnection != nil {
		state.VerifiedChains = chains
		return config.VerifyConnection(state)
	}
	return nil
}

func chainOptions(config *tls.Config, certificates []*x509.Certificate) x509.VerifyOptions {
	opts := x509.VerifyOptions{Intermediates: x509.NewCertPool(), KeyUsages: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}
	if config != nil && config.Time != nil {
		opts.CurrentTime = config.Time()
	}
	for i := 1; i < len(certificates); i++ {
		opts.Intermediates.AddCert(certificates[i])
	}
	return opts
}

func verifyChain(certificates []*x509.Certificate, opts x509.VerifyOptions) ([][]*x509.Certificate, error) {
	if len(certificates) == 0 {
		return nil, errors.New("missing server certificate")
	}
	chains, err := certificates[0].Verify(opts)
	if err != nil || !fips140.Enabled() {
		return chains, err
	}
	// 自定义验证器也执行发行工具链 crypto/tls 对 FIPS 证书链的密钥限制。
	chains = slices.DeleteFunc(chains, func(chain []*x509.Certificate) bool {
		return slices.ContainsFunc(chain, func(cert *x509.Certificate) bool {
			switch key := cert.PublicKey.(type) {
			case *rsa.PublicKey:
				return key.N.BitLen() < 2048
			case *ecdsa.PublicKey:
				return key.Curve != elliptic.P256() && key.Curve != elliptic.P384() && key.Curve != elliptic.P521()
			case ed25519.PublicKey:
				return false
			default:
				return true
			}
		})
	})
	if len(chains) == 0 {
		return nil, errors.New("no FIPS-compatible TLS certificate chain")
	}
	return chains, nil
}

func (transport *caHostnameTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	pool := transport.server
	if choose := transport.standard.Proxy; choose != nil {
		proxy, err := choose(request)
		if err != nil {
			if request.Body != nil {
				_ = request.Body.Close()
			}
			return nil, err
		}
		request = withRequestProxy(request, proxy)
		if proxy != nil && proxy.Scheme == "https" {
			pool = transport.proxy
		}
	}
	response, err := pool.RoundTrip(request)
	if err == nil && response.TLS != nil {
		transport.verified.served(response.TLS.PeerCertificates)
	}
	return response, err
}

func (transport *caHostnameTransport) CloseIdleConnections() {
	transport.server.CloseIdleConnections()
	transport.proxy.CloseIdleConnections()
}
