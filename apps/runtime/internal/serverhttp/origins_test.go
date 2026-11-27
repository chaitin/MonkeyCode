// [INPUT]: 依赖独立测试 CA、可换证的 HTTPS 服务与命令级传输。
// [OUTPUT]: 验证产品 CA 源记录、地址隔离、取消/超时保留、过期和换证撤销，以及旧连接迟到回包。
// [POS]: 引擎 TLS 参数选择依据的真实握手回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package serverhttp

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestUsesProductCARetainsEvidenceOnRequestFailure(t *testing.T) {
	_, issue := useTestCA(t)
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/wait":
			<-r.Context().Done()
		case "/disconnect":
			connection, _, err := w.(http.Hijacker).Hijack()
			if err == nil {
				_ = connection.Close()
			}
		default:
			w.WriteHeader(http.StatusNoContent)
		}
	}))
	server.TLS = &tls.Config{Certificates: []tls.Certificate{issue("wrong-host")}}
	server.Config.ErrorLog = log.New(io.Discard, "", 0)
	server.StartTLS()
	t.Cleanup(server.Close)
	restore, err := Install(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(restore)
	client := &http.Client{Timeout: time.Second}
	response, err := client.Get(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	_ = response.Body.Close()
	for _, path := range []string{"/cancel", "/wait", "/disconnect"} {
		t.Run(path, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
			defer cancel()
			if path == "/cancel" {
				cancel()
			}
			request, err := http.NewRequestWithContext(ctx, http.MethodGet, server.URL+path, nil)
			if err != nil {
				t.Fatal(err)
			}
			if response, err := client.Do(request); err == nil {
				_ = response.Body.Close()
				t.Fatal("expected request failure")
			}
			if !UsesProductCA(server.URL + "/mcp") {
				t.Fatal("request failure revoked verified certificate evidence")
			}
		})
	}
}

func TestUsesProductCARequiresVerifiedOrigin(t *testing.T) {
	_, issue := useTestCA(t)
	otherCA, other := testAuthority(t)
	previous := http.DefaultTransport
	base := previous.(*http.Transport).Clone()
	roots := x509.NewCertPool()
	roots.AppendCertsFromPEM([]byte(otherCA))
	var now atomic.Int64
	now.Store(time.Now().UnixNano())
	base.TLSClientConfig = &tls.Config{RootCAs: roots, Time: func() time.Time { return time.Unix(0, now.Load()) }}
	base.DisableKeepAlives = true
	http.DefaultTransport = base
	t.Cleanup(func() { http.DefaultTransport = previous; base.CloseIdleConnections() })
	var certificate atomic.Pointer[tls.Certificate]
	var requests atomic.Int32
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != "/api/v1/me" {
			t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
		}
		requests.Add(1)
		w.WriteHeader(http.StatusNoContent)
	}))
	server.TLS = &tls.Config{GetConfigForClient: func(*tls.ClientHelloInfo) (*tls.Config, error) {
		return &tls.Config{Certificates: []tls.Certificate{*certificate.Load()}}, nil
	}}
	server.Config.ErrorLog = log.New(io.Discard, "", 0)
	server.StartTLS()
	t.Cleanup(server.Close)
	restore, err := Install(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(restore)
	client := &http.Client{Timeout: 3 * time.Second}
	if UsesProductCA(server.URL) {
		t.Fatal("unvisited origin enabled compatibility")
	}
	for _, test := range []struct {
		name        string
		certificate tls.Certificate
		connected   bool
		compatible  bool
	}{
		{"product matching name", issue("valid"), true, true},
		{"other trusted CA", other("valid"), true, false},
		{"product mismatched name", issue("wrong-host"), true, true},
		{"expired product certificate", issue("expired"), false, false},
		{"product restored", issue("valid"), true, true},
		{"wrong certificate usage", issue("client-auth"), false, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			certificate.Store(&test.certificate)
			before := requests.Load()
			response, err := client.Get(server.URL + "/api/v1/me")
			if response != nil {
				_ = response.Body.Close()
			}
			if (err == nil) != test.connected {
				t.Fatalf("connection: %v", err)
			}
			for _, path := range []string{"/v1", "/mcp", "/prefix/mcp?session=one"} {
				if UsesProductCA(server.URL+path) != test.compatible {
					t.Fatalf("wrong TLS selection for %s", path)
				}
			}
			for _, target := range []string{"https://127.0.0.1:1/mcp", strings.Replace(server.URL, "127.0.0.1", "localhost", 1), strings.Replace(server.URL, "https://", "http://", 1), strings.Replace(server.URL, "https://", "https://user@", 1)} {
				if UsesProductCA(target) {
					t.Fatalf("TLS selection escaped the verified origin: %s", target)
				}
			}
			want := int32(0)
			if test.connected {
				want = 1
			}
			if got := requests.Load() - before; got != want {
				t.Fatalf("received %d requests, want %d", got, want)
			}
		})
	}
	valid := issue("valid")
	certificate.Store(&valid)
	response, err := client.Get(server.URL + "/api/v1/me")
	if err != nil {
		t.Fatal(err)
	}
	_ = response.Body.Close()
	now.Store(time.Now().Add(2 * time.Hour).UnixNano())
	if UsesProductCA(server.URL) {
		t.Fatal("expired verification enabled compatibility")
	}
	restore()
	if UsesProductCA(server.URL) {
		t.Fatal("verification survived command exit")
	}
}

func TestLateResponseCannotRestoreRevokedCertificate(t *testing.T) {
	_, issue := useTestCA(t)
	started, release := make(chan struct{}), make(chan struct{})
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/slow" {
			close(started)
			select {
			case <-release:
			case <-r.Context().Done():
			}
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	var current atomic.Pointer[tls.Certificate]
	first, expired := issue("wrong-host"), issue("expired")
	current.Store(&first)
	server.TLS = &tls.Config{GetConfigForClient: func(*tls.ClientHelloInfo) (*tls.Config, error) {
		return &tls.Config{Certificates: []tls.Certificate{*current.Load()}}, nil
	}}
	server.Config.ErrorLog = log.New(io.Discard, "", 0)
	server.StartTLS()
	t.Cleanup(server.Close)
	restore, err := Install(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(restore)
	client := &http.Client{Timeout: 5 * time.Second}
	get := func(path string) error {
		response, err := client.Get(server.URL + path)
		if response != nil {
			response.Body.Close()
		}
		return err
	}
	if err := get("/"); err != nil || !UsesProductCA(server.URL) {
		t.Fatalf("initial certificate evidence missing: %v", err)
	}
	result := make(chan error, 1)
	go func() { result <- get("/slow") }()
	select {
	case <-started:
	case err := <-result:
		t.Fatalf("slow request did not reach server: %v", err)
	}
	current.Store(&expired)
	err = get("/")
	close(release)
	if err == nil {
		t.Fatal("expired certificate accepted")
	}
	if err := <-result; err != nil {
		t.Fatalf("earlier request on valid connection: %v", err)
	}
	if UsesProductCA(server.URL) {
		t.Fatal("late response restored revoked certificate evidence")
	}
}
