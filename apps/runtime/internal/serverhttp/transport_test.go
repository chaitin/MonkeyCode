// [INPUT]: 依赖测试 CA 签发的 HTTPS 服务、HTTPS 代理与命令级 HTTP 配置。
// [OUTPUT]: 验证产品 CA 仅用于选定服务端，HTTPS 代理独立校验名称与信任根；覆盖本机 MCP、HTTP/2 与 WebSocket Upgrade。
// [POS]: serverhttp 的传输回归；每例恢复默认传输，不使用真实服务器或凭据。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package serverhttp

import (
	"context"
	"crypto/tls"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestAdditionalCAPreservesWebSocketUpgrade(t *testing.T) {
	_, issue := useTestCA(t)
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		connection, err := websocket.Accept(w, r, nil)
		if err == nil {
			_ = connection.CloseNow()
		}
	}))
	server.EnableHTTP2 = true
	server.TLS = &tls.Config{Certificates: []tls.Certificate{issue("wrong-host")}}
	server.StartTLS()
	defer server.Close()
	restore, err := Install(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	defer restore()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	connection, _, err := websocket.Dial(ctx, server.URL, nil)
	if err != nil {
		t.Fatal(err)
	}
	_ = connection.CloseNow()
}

func TestAdditionalCADoesNotDisableHTTPSProxyVerification(t *testing.T) {
	_, issue := useTestCA(t)
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) }))
	server.TLS = &tls.Config{Certificates: []tls.Certificate{issue("wrong-host")}}
	server.StartTLS()
	defer server.Close()
	var reached atomic.Bool
	proxy := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reached.Store(true)
		target, _ := url.Parse(server.URL)
		if r.Method != http.MethodConnect || r.Host != target.Host {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		upstream, err := net.Dial("tcp", target.Host)
		if err != nil {
			w.WriteHeader(http.StatusBadGateway)
			return
		}
		downstream, _, err := w.(http.Hijacker).Hijack()
		if err != nil {
			_ = upstream.Close()
			return
		}
		_, _ = downstream.Write([]byte("HTTP/1.1 200 Connection Established\r\n\r\n"))
		go func() { _, _ = io.Copy(upstream, downstream); _ = upstream.Close() }()
		_, _ = io.Copy(downstream, upstream)
		_ = downstream.Close()
	}))
	proxy.TLS = &tls.Config{Certificates: []tls.Certificate{issue("valid")}}
	proxy.StartTLS()
	defer proxy.Close()
	proxy.Config.ErrorLog = log.New(io.Discard, "", 0)
	for _, trustProxy := range []bool{false, true} {
		reached.Store(false)
		base := http.DefaultTransport
		configured := base.(*http.Transport).Clone()
		proxyURL, _ := url.Parse(proxy.URL)
		configured.Proxy = http.ProxyURL(proxyURL)
		configured.GetProxyConnectHeader = func(_ context.Context, target *url.URL, _ string) (http.Header, error) {
			if target.String() != proxyURL.String() {
				return nil, errors.New("proxy header callback lost HTTPS URL")
			}
			return nil, nil
		}
		configured.OnProxyConnectResponse = func(_ context.Context, target *url.URL, _ *http.Request, _ *http.Response) error {
			if target.String() != proxyURL.String() {
				return errors.New("proxy response callback lost HTTPS URL")
			}
			return nil
		}
		if trustProxy {
			configured.TLSClientConfig = proxy.Client().Transport.(*http.Transport).TLSClientConfig.Clone()
			// 目标服务的显式名称不应覆盖代理证书的 IP SAN。
			configured.TLSClientConfig.ServerName = "origin.invalid"
		}
		http.DefaultTransport = configured
		func() {
			defer func() { http.DefaultTransport = base; configured.CloseIdleConnections() }()
			restore, err := Install(server.URL)
			if err != nil {
				t.Fatal(err)
			}
			defer restore()
			client := &http.Client{Timeout: 3 * time.Second}
			res, err := client.Get(server.URL)
			if res != nil {
				res.Body.Close()
			}
			if trustProxy {
				if err != nil || !reached.Load() || res.StatusCode != http.StatusNoContent {
					t.Fatalf("trusted HTTPS proxy failed: %v", err)
				}
			} else {
				var certificate *tls.CertificateVerificationError
				if reached.Load() || !errors.As(err, &certificate) {
					t.Fatalf("additional CA bypassed HTTPS proxy verification: %v", err)
				}
			}
		}()
	}
}

func TestAdditionalCAPreservesTLSVerification(t *testing.T) {
	_, issue := useTestCA(t)
	other := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) }))
	defer other.Close()
	other.Config.ErrorLog = log.New(io.Discard, "", 0)
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/redirect" {
			http.Redirect(w, r, other.URL, http.StatusTemporaryRedirect)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	server.EnableHTTP2 = true
	server.TLS = &tls.Config{Certificates: []tls.Certificate{issue("valid")}}
	server.StartTLS()
	defer server.Close()
	server.Config.ErrorLog = log.New(io.Discard, "", 0)
	client := &http.Client{Timeout: 3 * time.Second}
	request := func(target string, allowed bool) {
		t.Helper()
		response, err := client.Get(target)
		if response != nil {
			response.Body.Close()
		}
		if (err == nil) != allowed {
			t.Fatalf("request %s: allowed=%v err=%v", target, allowed, err)
		}
		if allowed && response.ProtoMajor != 2 {
			t.Fatalf("direct server connection lost HTTP/2: %s", response.Proto)
		}
	}
	base := http.DefaultTransport
	request(server.URL, false)
	restore, err := Install(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	defer restore()
	request(server.URL+"/api/v1/me", true)
	request(other.URL, false)
	request(server.URL+"/redirect", false)

	restore()
	if http.DefaultTransport != base {
		t.Fatal("policy survived command exit")
	}
	request(server.URL, false)
}

func TestInstallRejectsInvalidCA(t *testing.T) {
	previous := bundledCA
	bundledCA = "invalid"
	defer func() { bundledCA = previous }()
	base := http.DefaultTransport
	if _, err := Install("https://server.invalid"); err == nil {
		t.Fatal("invalid CA accepted")
	}
	if http.DefaultTransport != base {
		t.Fatal("failed install changed the default transport")
	}
}

func TestProductCAIsRestrictedToSelectedServer(t *testing.T) {
	_, issue := useTestCA(t)
	var redirect string
	start := func() *httptest.Server {
		server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/redirect" {
				http.Redirect(w, r, redirect, http.StatusFound)
				return
			}
			w.WriteHeader(http.StatusNoContent)
		}))
		server.TLS = &tls.Config{Certificates: []tls.Certificate{issue("wrong-host")}}
		server.Config.ErrorLog = log.New(io.Discard, "", 0)
		server.StartTLS()
		t.Cleanup(server.Close)
		return server
	}
	selected, other := start(), start()
	redirect = other.URL
	restore, err := Install("  " + selected.URL + "/deployment  ")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(restore)
	response, err := http.Get(selected.URL)
	if err != nil {
		t.Fatal(err)
	}
	_ = response.Body.Close()
	for _, target := range []string{other.URL, selected.URL + "/redirect"} {
		if response, err := http.Get(target); err == nil {
			_ = response.Body.Close()
			t.Fatalf("product CA escaped selected origin: %s", target)
		}
	}
	if UsesProductCA(other.URL) {
		t.Fatal("unselected server enabled engine insecure")
	}
	for _, insecure := range []bool{false, true} {
		client, err := NewClient(insecure)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(client.CloseIdleConnections)
		response, err := client.Get(selected.URL)
		if response != nil {
			_ = response.Body.Close()
		}
		if (err == nil) != insecure {
			t.Fatalf("local MCP insecure=%v: %v", insecure, err)
		}
	}
}
