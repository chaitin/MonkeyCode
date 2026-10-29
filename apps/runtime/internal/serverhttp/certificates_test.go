// [INPUT]: 依赖 Go x509 与测试时独立生成的 CA、服务器证书。
// [OUTPUT]: 验证内置 CA 名称兼容、有效期、用途和远端不能提供信任根。
// [POS]: 证书验证器回归；临时替换包内 CA，不提供运行时信任配置入口。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package serverhttp

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"math/big"
	"net"
	"testing"
	"time"
)

func testAuthority(t *testing.T) (string, func(string) tls.Certificate) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	ca := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "test CA"}, NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour), IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign, MaxPathLenZero: true}
	der, err := x509.CreateCertificate(rand.Reader, ca, ca, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	caPEM := string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}))
	return caPEM, func(kind string) tls.Certificate {
		t.Helper()
		leaf := &x509.Certificate{SerialNumber: big.NewInt(2), NotBefore: ca.NotBefore, NotAfter: ca.NotAfter, DNSNames: []string{"localhost"}, IPAddresses: []net.IP{net.ParseIP("127.0.0.1")}, KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}
		switch kind {
		case "wrong-host":
			leaf.DNSNames = []string{"wrong.invalid"}
			leaf.IPAddresses = nil
		case "expired":
			leaf.NotBefore = time.Now().Add(-2 * time.Hour)
			leaf.NotAfter = time.Now().Add(-time.Hour)
		case "client-auth":
			leaf.ExtKeyUsage = []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth}
		}
		der, err := x509.CreateCertificate(rand.Reader, leaf, ca, &key.PublicKey, key)
		if err != nil {
			t.Fatal(err)
		}
		return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}
	}
}

func useTestCA(t *testing.T) (string, func(string) tls.Certificate) {
	t.Helper()
	ca, issue := testAuthority(t)
	previous := bundledCA
	bundledCA = ca
	t.Cleanup(func() { bundledCA = previous })
	return ca, issue
}

func certificatePEM(cert tls.Certificate) string {
	return string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: cert.Certificate[0]}))
}

func TestVerifyCertificate(t *testing.T) {
	ca, issue := useTestCA(t)
	unknownCA, unknown := testAuthority(t)
	valid := certificatePEM(issue("valid"))
	for _, test := range []struct {
		name, host string
		chain      []string
		ok         bool
	}{
		{"DNS", "localhost", []string{valid}, true},
		{"IP", "127.0.0.1", []string{valid, ca}, true},
		{"shared certificate hostname", "other.invalid", []string{valid}, true},
		{"expired", "localhost", []string{certificatePEM(issue("expired"))}, false},
		{"wrong usage", "localhost", []string{certificatePEM(issue("client-auth"))}, false},
		{"unknown issuer", "localhost", []string{certificatePEM(unknown("valid")), unknownCA}, false},
		{"invalid PEM", "localhost", []string{"garbage"}, false},
		{"trailing data", "localhost", []string{valid + "garbage"}, false},
		{"missing host", "", []string{valid}, false},
		{"missing chain", "localhost", nil, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			err := VerifyCertificate(test.host, test.chain)
			if (err == nil) != test.ok {
				t.Fatalf("allowed=%v error=%v", test.ok, err)
			}
		})
	}
}

func TestBundledCertificateIsPublicCA(t *testing.T) {
	block, rest := pem.Decode([]byte(Certificates()))
	if block == nil || block.Type != "CERTIFICATE" || len(rest) != 0 {
		t.Fatal("bundled certificate must be one public PEM certificate")
	}
	ca, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		t.Fatal(err)
	}
	if !ca.IsCA || ca.KeyUsage&x509.KeyUsageCertSign == 0 {
		t.Fatal("bundled certificate cannot sign server certificates")
	}
	if err := ca.CheckSignatureFrom(ca); err != nil {
		t.Fatal(err)
	}
}
