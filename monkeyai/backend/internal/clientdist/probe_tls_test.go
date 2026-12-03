package clientdist

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"errors"
	"io"
	"log"
	"math/big"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

func probeCertificate(t *testing.T, usage x509.ExtKeyUsage, expired bool) (tls.Certificate, *x509.CertPool) {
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
	roots := x509.NewCertPool()
	roots.AddCert(ca)
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}, roots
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
			cert, roots := probeCertificate(t, tc.usage, tc.expired)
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
			if tc.untrusted {
				roots = x509.NewCertPool()
			}
			tr := &http.Transport{TLSClientConfig: &tls.Config{RootCAs: roots}}
			old := http.DefaultTransport
			http.DefaultTransport = tr
			defer func() { http.DefaultTransport = old; tr.CloseIdleConnections() }()
			err := probe(t.Context(), up.URL+"/"+tc.path, sample)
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
			if err := probe(t.Context(), "https://192.0.2.17/probe", sample); !errors.As(err, &e) || e.Code != "client_storage_tls_name" {
				t.Fatalf("HTTPS 代理自身的证书名称必须匹配：%v", err)
			}
		})
	}
	for _, address := range []string{"http://127.0.0.1/", "https://user@127.0.0.1/probe", "https://127.0.0.1/probe?token=test"} {
		var e *resource.Error
		if err := probe(t.Context(), address, sample); !errors.As(err, &e) || e.Code != "client_storage_config" {
			t.Errorf("非法下载地址未被拒绝：%v", err)
		}
	}
}
