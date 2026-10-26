// [INPUT]: 依赖标准 HTTP 传输、TLS 验证错误和调用方提供的附加 CA。
// [OUTPUT]: 提供内部 CA 验证传输，系统验证失败后独立验证产品 CA，并记录已验证的源。
// [POS]: 保留标准验证路径；兼容连接重新验链，失败握手不消耗请求正文。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package serverhttp

import (
	"crypto/tls"
	"crypto/x509"
	"errors"
	"io"
	"net/http"
	"sync"
)

type caHostnameTransport struct {
	standard, compatible, proxy *http.Transport
	roots                       *x509.CertPool
	verified                    verifiedOrigins
}

// withCAHostnameFallback 不改变 base；仅供已限定服务端来源的传输调用。
func withCAHostnameFallback(base *http.Transport, caPEM string) (http.RoundTripper, error) {
	if base.DialTLS != nil || base.DialTLSContext != nil {
		return nil, errors.New("CA hostname compatibility requires the standard TLS dialer")
	}
	roots := x509.NewCertPool()
	if !roots.AppendCertsFromPEM([]byte(caPEM)) {
		return nil, errors.New("CA hostname compatibility requires valid PEM certificates")
	}
	compatible := base.Clone()
	if compatible.TLSClientConfig == nil {
		compatible.TLSClientConfig = &tls.Config{}
	}
	configuration := compatible.TLSClientConfig
	verifyPeer, verifyConnection := configuration.VerifyPeerCertificate, configuration.VerifyConnection
	// Go 没有单独关闭名称校验的开关；此回调必须重新执行完整的 CA 链验证。
	configuration.InsecureSkipVerify = true
	configuration.VerifyPeerCertificate = nil
	configuration.VerifyConnection = func(state tls.ConnectionState) error {
		chains, err := verifyCAChain(configuration, roots, state.PeerCertificates)
		if err != nil {
			return &tls.CertificateVerificationError{UnverifiedCertificates: state.PeerCertificates, Err: err}
		}
		if verifyPeer != nil && !state.DidResume {
			raw := make([][]byte, len(state.PeerCertificates))
			for i, certificate := range state.PeerCertificates {
				raw[i] = certificate.Raw
			}
			if err := verifyPeer(raw, chains); err != nil {
				return err
			}
		}
		if verifyConnection != nil {
			state.VerifiedChains = chains
			return verifyConnection(state)
		}
		return nil
	}
	return &caHostnameTransport{standard: base, compatible: compatible, proxy: httpsProxyTransport(base, compatible), roots: roots}, nil
}

func verifyCAChain(configuration *tls.Config, roots *x509.CertPool, certificates []*x509.Certificate) ([][]*x509.Certificate, error) {
	if len(certificates) == 0 {
		return nil, errors.New("missing server certificate")
	}
	options := x509.VerifyOptions{Roots: roots, Intermediates: x509.NewCertPool(), KeyUsages: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}
	if configuration != nil && configuration.Time != nil {
		options.CurrentTime = configuration.Time()
	}
	for _, certificate := range certificates[1:] {
		options.Intermediates.AddCert(certificate)
	}
	return certificates[0].Verify(options)
}

func (transport *caHostnameTransport) RoundTrip(request *http.Request) (response *http.Response, err error) {
	defer func() { transport.rememberCertificate(request.URL, response, err) }()
	first := request.Clone(request.Context())
	var body *heldRequestBody
	if request.Body != nil && request.Body != http.NoBody {
		body = &heldRequestBody{ReadCloser: request.Body}
		first.Body = body
		defer body.release()
	}
	response, err = transport.standard.RoundTrip(first)
	var verification *tls.CertificateVerificationError
	if !errors.As(err, &verification) {
		return response, err
	}
	if _, verifyErr := verifyCAChain(transport.standard.TLSClientConfig, transport.roots, verification.UnverifiedCertificates); verifyErr != nil {
		return response, err
	}
	next := request.Clone(request.Context())
	if body != nil {
		// 只重用握手失败前尚未读取的正文；已读取的流不自动重放。
		if !body.reuse() {
			return response, err
		}
		next.Body = body
	}
	if transport.standard.Proxy != nil {
		proxy, proxyErr := transport.standard.Proxy(next)
		if proxyErr != nil {
			if next.Body != nil {
				_ = next.Body.Close()
			}
			return nil, proxyErr
		}
		if proxy != nil && proxy.Scheme == "https" {
			return transport.proxy.RoundTrip(withHTTPSProxy(next, proxy))
		}
	}
	return transport.compatible.RoundTrip(next)
}

func (transport *caHostnameTransport) CloseIdleConnections() {
	transport.standard.CloseIdleConnections()
	transport.compatible.CloseIdleConnections()
	transport.proxy.CloseIdleConnections()
}

// heldRequestBody 延迟失败尝试的 Close；成功请求仍由标准传输决定关闭时机。
type heldRequestBody struct {
	io.ReadCloser
	mu                     sync.Mutex
	read, closed, released bool
}

func (body *heldRequestBody) Read(buffer []byte) (int, error) {
	body.mu.Lock()
	body.read = true
	body.mu.Unlock()
	return body.ReadCloser.Read(buffer)
}

func (body *heldRequestBody) Close() error {
	body.mu.Lock()
	defer body.mu.Unlock()
	if body.closed {
		return nil
	}
	body.closed = true
	if body.released {
		return body.ReadCloser.Close()
	}
	return nil
}

func (body *heldRequestBody) release() {
	body.mu.Lock()
	defer body.mu.Unlock()
	if body.released {
		return
	}
	body.released = true
	if body.closed {
		_ = body.ReadCloser.Close()
	}
}

func (body *heldRequestBody) reuse() bool {
	body.mu.Lock()
	defer body.mu.Unlock()
	if body.read {
		return false
	}
	body.closed = false
	body.released = true
	return true
}
