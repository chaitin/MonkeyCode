// [INPUT]: 依赖独立测试 CA、本机 HTTPS/HTTP2 与不可重放的流式请求正文。
// [OUTPUT]: 验证名称兼容限定于附加 CA，其他可信根仍匹配 DNS/IP，错误证书不接收请求。
// [POS]: TLS 兼容传输回归；标准连接与兼容连接均校验真实握手和正文生命周期。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package serverhttp

import (
	"crypto/tls"
	"crypto/x509"
	"errors"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestCAFallbackRevalidatesNewHandshake(t *testing.T) {
	ca, issue := testAuthority(t)
	otherCA, other := testAuthority(t)
	roots := x509.NewCertPool()
	roots.AppendCertsFromPEM([]byte(ca))
	roots.AppendCertsFromPEM([]byte(otherCA))
	for _, test := range []struct {
		name        string
		replacement tls.Certificate
		ok          bool
	}{
		{"same CA", issue("wrong-host"), true},
		{"other trusted CA", other("valid"), false},
		{"expired", issue("expired"), false},
		{"wrong usage", issue("client-auth"), false},
	} {
		t.Run(test.name, func(t *testing.T) {
			initial := issue("wrong-host")
			var handshakes, requests atomic.Int32
			server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				requests.Add(1)
				w.WriteHeader(http.StatusNoContent)
			}))
			server.TLS = &tls.Config{GetCertificate: func(*tls.ClientHelloInfo) (*tls.Certificate, error) {
				if handshakes.Add(1) == 1 {
					return &initial, nil
				}
				return &test.replacement, nil
			}}
			server.Config.ErrorLog = log.New(io.Discard, "", 0)
			server.StartTLS()
			defer server.Close()
			base := http.DefaultTransport.(*http.Transport).Clone()
			base.TLSClientConfig = &tls.Config{RootCAs: roots}
			transport, err := withCAHostnameFallback(base, ca)
			if err != nil {
				t.Fatal(err)
			}
			client := &http.Client{Transport: transport}
			defer client.CloseIdleConnections()
			response, err := client.Get(strings.Replace(server.URL, "127.0.0.1", "localhost", 1))
			if response != nil {
				response.Body.Close()
			}
			if (err == nil) != test.ok {
				t.Fatalf("allowed=%v err=%v", test.ok, err)
			}
			if handshakes.Load() != 2 {
				t.Fatalf("did not exercise fallback: %d handshakes", handshakes.Load())
			}
			want := int32(0)
			if test.ok {
				want = 1
			}
			if requests.Load() != want {
				t.Fatalf("received %d requests, want %d", requests.Load(), want)
			}
		})
	}
}

func TestCAHostnameFallback(t *testing.T) {
	ca, issue := testAuthority(t)
	existingCA, existing := testAuthority(t)
	_, unknown := testAuthority(t)
	start := func(certificate tls.Certificate) (*httptest.Server, *atomic.Int32) {
		requests := new(atomic.Int32)
		server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			requests.Add(1)
			body, err := io.ReadAll(r.Body)
			if err != nil {
				t.Errorf("read request: %v", err)
			}
			_, _ = w.Write(body)
		}))
		server.EnableHTTP2 = true
		server.TLS = &tls.Config{Certificates: []tls.Certificate{certificate}}
		server.Config.ErrorLog = log.New(io.Discard, "", 0)
		server.StartTLS()
		t.Cleanup(server.Close)
		return server, requests
	}
	roots := x509.NewCertPool()
	roots.AppendCertsFromPEM([]byte(ca))
	roots.AppendCertsFromPEM([]byte(existingCA))
	base := http.DefaultTransport.(*http.Transport).Clone()
	base.TLSClientConfig = &tls.Config{RootCAs: roots}
	transport, err := withCAHostnameFallback(base, ca)
	if err != nil {
		t.Fatal(err)
	}
	client := &http.Client{Transport: transport}
	t.Cleanup(client.CloseIdleConnections)
	for _, test := range []struct {
		name string
		cert tls.Certificate
		ok   bool
	}{
		{"product matching IP", issue("valid"), true},
		{"product mismatched IP", issue("wrong-host"), true},
		{"product expired", issue("expired"), false},
		{"product wrong usage", issue("client-auth"), false},
		{"existing root matching IP", existing("valid"), true},
		{"existing root mismatched IP", existing("wrong-host"), false},
		{"unknown root", unknown("valid"), false},
		{"unknown root mismatched IP", unknown("wrong-host"), false},
	} {
		t.Run(test.name, func(t *testing.T) {
			server, requests := start(test.cert)
			for _, hostname := range []string{"127.0.0.1", "localhost"} {
				target := strings.Replace(server.URL, "127.0.0.1", hostname, 1)
				body := &streamBody{Reader: strings.NewReader("streamed request")}
				request, _ := http.NewRequest(http.MethodPost, target, body)
				if request.GetBody != nil {
					t.Fatal("test body must not be replayable")
				}
				response, err := client.Do(request)
				if (err == nil) != test.ok {
					t.Fatalf("%s allowed=%v err=%v", hostname, test.ok, err)
				}
				if test.ok {
					data, readErr := io.ReadAll(response.Body)
					response.Body.Close()
					if readErr != nil || string(data) != "streamed request" || response.ProtoMajor != 2 {
						t.Fatalf("response=%s protocol=%s err=%v", data, response.Proto, readErr)
					}
				} else {
					var certificate *tls.CertificateVerificationError
					if !errors.As(err, &certificate) {
						t.Fatalf("lost certificate error: %v", err)
					}
				}
				if body.closed.Load() != 1 {
					t.Fatalf("body closed %d times", body.closed.Load())
				}
			}
			want := int32(0)
			if test.ok {
				want = 2
			}
			if requests.Load() != want {
				t.Fatalf("server received %d requests, want %d", requests.Load(), want)
			}
		})
	}
	if _, err := withCAHostnameFallback(base, ""); err == nil {
		t.Fatal("missing CA enabled compatibility")
	}
}

type streamBody struct {
	*strings.Reader
	closed atomic.Int32
}

func (body *streamBody) Read(buffer []byte) (int, error) {
	if body.closed.Load() != 0 {
		return 0, errors.New("request body closed before read")
	}
	return body.Reader.Read(buffer)
}
func (body *streamBody) Close() error {
	body.closed.Add(1)
	return nil
}
