// [INPUT]: 依赖 stdin 测试配置、回环 TLS 监听器和中转替身。
// [OUTPUT]: 提供本仓可构建的中转测试进程，stdout 仅发布端口与公开证书。
// [POS]: TypeScript 契约程序启动的 Go 测试服务；EOF 或信号终止并关闭所有连接。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package main

import (
	"bufio"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/relayfixture"
	"github.com/chaitin/MonkeyAI/runtime/internal/tunnel"
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
func run() error {
	reader := bufio.NewReaderSize(os.Stdin, tunnel.HandshakeLimit+1)
	line, err := reader.ReadSlice('\n')
	if err != nil || len(line) > tunnel.HandshakeLimit {
		return errors.New("invalid fixture init")
	}
	var cfg relayfixture.Config
	if json.Unmarshal(line, &cfg) != nil {
		return errors.New("invalid fixture config")
	}
	relay, err := relayfixture.New(cfg)
	if err != nil {
		return err
	}
	defer relay.Close()
	cert, pemBytes, err := certificate()
	if err != nil {
		return err
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return err
	}
	defer listener.Close()
	root, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	server := &http.Server{Handler: relay, ReadHeaderTimeout: 10 * time.Second, MaxHeaderBytes: tunnel.HandshakeLimit, BaseContext: func(net.Listener) context.Context { return root }}
	publicURL := "https://" + listener.Addr().String()
	relay.SetPublicURL(publicURL)
	done := make(chan error, 1)
	go func() {
		done <- server.Serve(tls.NewListener(listener, &tls.Config{Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS12}))
	}()
	if err := json.NewEncoder(os.Stdout).Encode(map[string]any{"event": "ready", "url": publicURL, "certificate": string(pemBytes)}); err != nil {
		return err
	}
	inputDone := make(chan struct{})
	go func() { _, _ = io.Copy(io.Discard, reader); close(inputDone) }()
	select {
	case <-root.Done():
	case <-inputDone:
	case err := <-done:
		if !errors.Is(err, http.ErrServerClosed) {
			return err
		}
	}
	stop()
	relay.Close()
	deadline, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	return server.Shutdown(deadline)
}
func certificate() (tls.Certificate, []byte, error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return tls.Certificate{}, nil, err
	}
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 128))
	if err != nil {
		return tls.Certificate{}, nil, err
	}
	template := x509.Certificate{SerialNumber: serial, Subject: pkix.Name{CommonName: "MonkeyAI relay fixture"}, NotBefore: time.Now().Add(-time.Minute), NotAfter: time.Now().Add(24 * time.Hour), KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}, IPAddresses: []net.IP{net.ParseIP("127.0.0.1")}}
	der, err := x509.CreateCertificate(rand.Reader, &template, &template, &key.PublicKey, key)
	if err != nil {
		return tls.Certificate{}, nil, err
	}
	private, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		return tls.Certificate{}, nil, err
	}
	certPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	pair, err := tls.X509KeyPair(certPEM, pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: private}))
	return pair, certPEM, err
}
