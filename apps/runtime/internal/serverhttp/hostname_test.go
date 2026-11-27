// [INPUT]: 依赖独立测试 CA、本机 HTTPS/HTTP2 与不可重放的流式请求正文。
// [OUTPUT]: 验证名称兼容限定于附加 CA，其他可信根仍匹配 DNS/IP，错误证书不接收请求。
// [POS]: 验证首次连接、复用与换证的握手次数，以及 HTTP/2 流式正文的生命周期。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package serverhttp

import (
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestSingleHandshakeAndCertificateRotation(t *testing.T) {
	ca, issue := testAuthority(t)
	otherCA, other := testAuthority(t)
	roots := x509.NewCertPool()
	roots.AppendCertsFromPEM([]byte(otherCA))
	for _, test := range []struct {
		name        string
		replacement tls.Certificate
		ok          bool
	}{
		{"same CA", issue("wrong-host"), true},
		{"other trusted CA", other("valid"), true},
		{"other CA wrong name", other("wrong-host"), false},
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
			target := strings.Replace(server.URL, "127.0.0.1", "localhost", 1)
			transport, err := WithServerCA(base, target, ca)
			if err != nil {
				t.Fatal(err)
			}
			client := &http.Client{Transport: transport}
			defer client.CloseIdleConnections()
			for i := 0; i < 2; i++ {
				response, err := client.Get(target)
				if err != nil {
					t.Fatal(err)
				}
				response.Body.Close()
				if n := handshakes.Load(); n != 1 {
					t.Fatalf("after GET %d: %d handshakes, want one", i+1, n)
				}
			}
			client.CloseIdleConnections()
			response, err := client.Get(target)
			if response != nil {
				response.Body.Close()
			}
			if (err == nil) != test.ok {
				t.Fatalf("allowed=%v err=%v", test.ok, err)
			}
			if handshakes.Load() != 2 {
				t.Fatalf("unexpected handshake count after rotation: %d", handshakes.Load())
			}
			want := int32(2)
			if test.ok {
				want++
			}
			if requests.Load() != want {
				t.Fatalf("received %d requests, want %d", requests.Load(), want)
			}
		})
	}
}

// ---- 两条信任路径都必须执行调用方的附加限制 ----
func TestScopedTLSVerifierPreservesCallerPolicy(t *testing.T) {
	product, issueProduct := testAuthority(t)
	system, issueSystem := testAuthority(t)
	roots := x509.NewCertPool()
	roots.AppendCertsFromPEM([]byte(system))
	denied := errors.New("caller rejected verified chain")
	for _, tc := range []struct {
		name string
		leaf tls.Certificate
	}{
		{"product", issueProduct("wrong-host")},
		{"system", issueSystem("valid")},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var requests atomic.Int32
			server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				requests.Add(1)
				w.WriteHeader(http.StatusNoContent)
			}))
			server.TLS = &tls.Config{Certificates: []tls.Certificate{tc.leaf}}
			server.Config.ErrorLog = log.New(io.Discard, "", 0)
			server.StartTLS()
			defer server.Close()
			var peerCalled atomic.Bool
			var reject atomic.Bool
			base := http.DefaultTransport.(*http.Transport).Clone()
			base.TLSClientConfig = &tls.Config{
				RootCAs: roots,
				VerifyPeerCertificate: func(raw [][]byte, chains [][]*x509.Certificate) error {
					if len(raw) == 0 || len(chains) == 0 {
						return errors.New("missing verified peer chain")
					}
					peerCalled.Store(true)
					return nil
				},
				VerifyConnection: func(state tls.ConnectionState) error {
					if !peerCalled.Load() || len(state.VerifiedChains) == 0 {
						return errors.New("caller verification order changed")
					}
					if reject.Load() {
						return denied
					}
					return nil
				},
			}
			var records strings.Builder
			rt, err := newServerTransport(base, server.URL, product, func(format string, args ...any) { fmt.Fprintf(&records, format+"\n", args...) })
			if err != nil {
				t.Fatal(err)
			}
			client := &http.Client{Transport: rt}
			defer client.CloseIdleConnections()
			previous := http.DefaultTransport
			http.DefaultTransport = rt
			defer func() { http.DefaultTransport = previous }()
			resp, err := client.Get(server.URL)
			if err != nil {
				t.Fatal(err)
			}
			resp.Body.Close()
			if UsesProductCA(server.URL) != (tc.name == "product") {
				t.Fatal("wrong trust recorded for the accepted connection")
			}
			client.CloseIdleConnections()
			reject.Store(true)
			peerCalled.Store(false)
			resp, err = client.Get(server.URL)
			if resp != nil {
				resp.Body.Close()
			}
			var verification *tls.CertificateVerificationError
			if !errors.Is(err, denied) || !errors.As(err, &verification) {
				t.Fatalf("lost caller rejection: %v", err)
			}
			if requests.Load() != 1 {
				t.Fatal("request arrived after verification veto")
			}
			if UsesProductCA(server.URL) {
				t.Fatal("caller rejection left prior certificate evidence active")
			}
			if log := records.String(); !strings.Contains(log, "verify_start") || !strings.Contains(log, "verify_done trust="+tc.name+" ok=false elapsed_ms=") {
				t.Fatalf("verification log: %s", log)
			}
		})
	}
}

func TestServerCertificateTrust(t *testing.T) {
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
				transport, err := WithServerCA(base, target, ca)
				if err != nil {
					t.Fatal(err)
				}
				client := &http.Client{Transport: transport}
				t.Cleanup(client.CloseIdleConnections)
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
	if _, err := WithServerCA(base, "https://localhost", ""); err == nil {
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
