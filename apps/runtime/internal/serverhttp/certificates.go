// [INPUT]: 依赖随二进制嵌入的 CA 公共证书与 Go x509 验证器。
// [OUTPUT]: 提供 Certificates 与 VerifyCertificate，导出可信根并验证内置 CA 链，兼容名称不匹配。
// [POS]: 产品 CA 的唯一来源；桌面、runtime 与设计进程复用该证书，不接收远端提供的信任根。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package serverhttp

import (
	"bytes"
	"crypto/x509"
	_ "embed"
	"encoding/pem"
	"errors"
)

//go:embed ca.crt
var bundledCA string

func Certificates() string { return bundledCA }

// VerifyCertificate 仅补充产品 CA 的信任；系统信任结果由 Chromium 自己保留。
func VerifyCertificate(hostname string, chain []string) error {
	if hostname == "" || len(chain) == 0 || len(chain) > 16 {
		return errors.New("invalid certificate verification request")
	}
	roots := x509.NewCertPool()
	if !roots.AppendCertsFromPEM([]byte(Certificates())) {
		return errors.New("invalid bundled CA certificates")
	}
	intermediates := x509.NewCertPool()
	var leaf *x509.Certificate
	for index, value := range chain {
		block, rest := pem.Decode([]byte(value))
		if block == nil || block.Type != "CERTIFICATE" || len(bytes.TrimSpace(rest)) != 0 {
			return errors.New("invalid certificate PEM")
		}
		cert, err := x509.ParseCertificate(block.Bytes)
		if err != nil {
			return err
		}
		if index == 0 {
			leaf = cert
		} else {
			intermediates.AddCert(cert)
		}
	}
	_, err := leaf.Verify(x509.VerifyOptions{Roots: roots, Intermediates: intermediates, KeyUsages: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}})
	return err
}
