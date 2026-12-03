package clientdist

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"errors"
	"io"
	"log"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

func probeCertificate(t *testing.T, usage x509.ExtKeyUsage, expired bool) (tls.Certificate, *x509.Certificate) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	caKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	ca := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "测试 CA"}, IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign, NotBefore: now.Add(-2 * time.Hour), NotAfter: now.Add(time.Hour)}
	der, err := x509.CreateCertificate(rand.Reader, ca, ca, &caKey.PublicKey, caKey)
	if err != nil {
		t.Fatal(err)
	}
	ca, err = x509.ParseCertificate(der)
	if err != nil {
		t.Fatal(err)
	}
	leaf := &x509.Certificate{SerialNumber: big.NewInt(2), DNSNames: []string{"download.test"}, KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{usage}, NotBefore: now.Add(-2 * time.Hour), NotAfter: now.Add(time.Hour)}
	if expired {
		leaf.NotAfter = now.Add(-time.Hour)
	}
	der, err = x509.CreateCertificate(rand.Reader, leaf, ca, &key.PublicKey, caKey)
	if err != nil {
		t.Fatal(err)
	}
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}, ca
}

func TestAnonymousIPProbe(t *testing.T) {
	sample := []byte("random-test-object")
	for _, tc := range []struct {
		name, path, code   string
		usage              x509.ExtKeyUsage
		expired, untrusted bool
	}{
		{"受信但无 IP SAN", "ok", "", x509.ExtKeyUsageServerAuth, false, false},
		{"未知签发者", "ok", "client_storage_tls_authority", x509.ExtKeyUsageServerAuth, false, true},
		{"过期证书", "ok", "client_storage_tls_invalid", x509.ExtKeyUsageServerAuth, true, false},
		{"仅客户端用途", "ok", "client_storage_tls_invalid", x509.ExtKeyUsageClientAuth, false, false},
		{"错误样本", "wrong", "client_storage_read", x509.ExtKeyUsageServerAuth, false, false},
		{"重定向", "redirect", "client_storage_read", x509.ExtKeyUsageServerAuth, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cert, ca := probeCertificate(t, tc.usage, tc.expired)
			up := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" {
					t.Error("读取探测携带凭据")
				}
				switch r.URL.Path {
				case "/redirect":
					http.Redirect(w, r, "/unexpected", http.StatusFound)
					return
				case "/unexpected":
					t.Error("不应跟随重定向")
					return
				case "/wrong":
					http.ServeContent(w, r, "probe", time.Time{}, strings.NewReader(strings.Repeat("X", len(sample))))
					return
				}
				http.ServeContent(w, r, "probe", time.Time{}, bytes.NewReader(sample))
			}))
			up.Config.ErrorLog = log.New(io.Discard, "", 0)
			up.TLS = &tls.Config{Certificates: []tls.Certificate{cert}}
			up.StartTLS()
			defer up.Close()
			roots := x509.NewCertPool()
			if !tc.untrusted {
				roots.AddCert(ca)
			}
			tr := &http.Transport{TLSClientConfig: &tls.Config{RootCAs: roots}}
			old := http.DefaultTransport
			http.DefaultTransport = tr
			defer func() { http.DefaultTransport = old; tr.CloseIdleConnections() }()
			err := probe(t.Context(), up.URL+"/"+tc.path, sample, "")
			if tc.code != "" {
				var e *resource.Error
				if !errors.As(err, &e) || e.Code != tc.code {
					t.Fatalf("期望 %s，得到 %v", tc.code, err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			dest, err := newStore(Destination{Kind: "oss", Root: up.URL + "/", Endpoint: up.URL, Region: "test", Bucket: "test", Access: "test"}, "test", "")
			if err != nil {
				t.Fatal(err)
			}
			req, _ := http.NewRequestWithContext(t.Context(), http.MethodHead, up.URL, nil)
			res, err := dest.api.Options().HTTPClient.Do(req)
			if err == nil {
				res.Body.Close()
			}
			var mismatch x509.HostnameError
			if !errors.As(err, &mismatch) {
				t.Fatalf("S3 客户端应保持地址校验，得到 %v", err)
			}
			proxy := tr.Clone()
			proxy.Proxy = http.ProxyURL(req.URL)
			http.DefaultTransport = proxy
			defer proxy.CloseIdleConnections()
			var e *resource.Error
			if err := probe(t.Context(), "https://192.0.2.17/probe", sample, ""); !errors.As(err, &e) || e.Code != "client_storage_tls_name" {
				t.Fatalf("HTTPS 代理自身的证书名称必须匹配：%v", err)
			}
		})
	}
	for _, address := range []string{"http://127.0.0.1/", "https://user@127.0.0.1/probe", "https://127.0.0.1/probe?token=test"} {
		var e *resource.Error
		if err := probe(t.Context(), address, sample, ""); !errors.As(err, &e) || e.Code != "client_storage_config" {
			t.Errorf("非法下载地址未被拒绝：%v", err)
		}
	}
}

func TestInstanceDownloadCA(t *testing.T) {
	cert, ca := probeCertificate(t, x509.ExtKeyUsageServerAuth, false)
	sample := []byte("sample")
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.ServeContent(w, r, "probe", time.Time{}, bytes.NewReader(sample))
	}))
	server.Config.ErrorLog = log.New(io.Discard, "", 0)
	server.TLS = &tls.Config{Certificates: []tls.Certificate{cert}}
	server.StartTLS()
	defer server.Close()
	file := filepath.Join(t.TempDir(), "instance.crt")
	if err := os.WriteFile(file, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: ca.Raw}), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("MONKEYAI_INSTANCE_DOWNLOAD_CA", file)
	t.Setenv("MONKEYAI_S3_ENDPOINT", "http://rustfs:9000")
	t.Setenv("MONKEYAI_S3_ACCESS_KEY", "test")
	t.Setenv("MONKEYAI_S3_SECRET_KEY", "test")
	tr := &http.Transport{TLSClientConfig: &tls.Config{RootCAs: x509.NewCertPool()}, DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, server.Listener.Addr().String())
	}}
	old := http.DefaultTransport
	http.DefaultTransport = tr
	defer func() { http.DefaultTransport = old; tr.CloseIdleConnections() }()
	for _, tc := range []struct{ name, public, root, kind, want string }{
		{"本机IP", "https://192.0.2.1", "", "instance", ""},
		{"同源域名", "https://DOWNLOAD.test", "https://download.test:0443/custom/", "instance", ""},
		{"含双连字符的同源域名仍检查名称", "https://cn--prod.example", "", "instance", "client_storage_tls_name"},
		{"同源域名仍检查名称", "https://wrong.test", "", "instance", "client_storage_tls_name"},
		{"外部 IP", "https://192.0.2.1", "https://192.0.2.2/releases/", "instance", "client_storage_tls_authority"},
		{"不同端口", "https://192.0.2.1", "https://192.0.2.1:9443/releases/", "instance", "client_storage_tls_authority"},
		{"同源第三方 OSS", "https://192.0.2.1", "https://192.0.2.1/releases/", "oss", "client_storage_tls_authority"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("MONKEYAI_CLIENT_DOWNLOAD_ROOT", tc.root)
			dest := Destination{Kind: tc.kind}
			if tc.kind == "oss" {
				dest = Destination{Kind: "oss", Endpoint: tc.public, Region: "test", Bucket: "test", Access: "test", Root: tc.root}
			}
			s, err := newStore(dest, "test", tc.public)
			if err != nil {
				t.Fatal(err)
			}
			if wantCA := tc.want != "client_storage_tls_authority"; (s.probeCA == file) != wantCA {
				t.Fatal("实例 CA 适用范围不符")
			}
			err = probe(t.Context(), s.root+"probe", sample, s.probeCA)
			if tc.want == "" {
				if err != nil {
					t.Fatal(err)
				}
				return
			}
			var e *resource.Error
			if !errors.As(err, &e) || e.Code != tc.want {
				t.Fatalf("期望 %s，得到 %v", tc.want, err)
			}
		})
	}
	// 使用能匹配证书的域名，确保普通请求失败的原因是没有额外信任，而非名称错误。
	res, err := http.Head("https://download.test/probe")
	if err == nil {
		res.Body.Close()
	}
	var unknown x509.UnknownAuthorityError
	if !errors.As(err, &unknown) {
		t.Fatalf("全局客户端不应信任实例 CA：%v", err)
	}
}
