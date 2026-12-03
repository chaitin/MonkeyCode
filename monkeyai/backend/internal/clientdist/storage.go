package clientdist

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/logging"
	"golang.org/x/net/idna"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"path"
	"strconv"
	"strings"
	"time"
)

type Destination struct {
	Kind     string `json:"kind"`
	Endpoint string `json:"endpoint,omitempty"`
	Region   string `json:"region,omitempty"`
	Bucket   string `json:"bucket,omitempty"`
	Prefix   string `json:"prefix,omitempty"`
	Root     string `json:"download_root,omitempty"`
	Access   string `json:"access_key,omitempty"`
}

func validEndpoint(raw string, https bool) bool {
	u, err := url.Parse(raw)
	return err == nil && u.Hostname() != "" && (u.Scheme == "https" || !https && u.Scheme == "http") && u.User == nil && !strings.ContainsAny(raw, "?#\\") && (u.Path == "" || u.Path == "/" || safeName(strings.TrimSuffix(strings.TrimPrefix(u.Path, "/"), "/")))
}
func (d Destination) validate() error {
	if d.Kind == "instance" {
		if d != (Destination{Kind: "instance"}) {
			return errors.New("实例存储不接受外部参数")
		}
		return nil
	}
	if d.Kind != "oss" || !validEndpoint(d.Endpoint, true) || !validEndpoint(d.Root, true) || !strings.HasSuffix(d.Root, "/") || d.Access == "" || d.Region == "" || !safeName(d.Bucket) || strings.Contains(d.Bucket, "/") || d.Prefix != "" && !safeName(d.Prefix) {
		return errors.New("OSS 需要 HTTPS 写入端点、桶、区域、凭据和末尾带 / 的 HTTPS 下载根")
	}
	return nil
}
func crypt(key []byte) (cipher.AEAD, error) {
	b, e := aes.NewCipher(key)
	if e != nil {
		return nil, e
	}
	return cipher.NewGCMWithRandomNonce(b)
}

type store struct {
	api                  *s3.Client
	bucket, prefix, root string
	instance             bool
	probeCA              string
}

const publicBucket = "monkeyai-client-downloads"

func sameDownloadOrigin(public, root string) bool {
	endpoint := func(raw string) string {
		u, err := url.Parse(raw)
		if err != nil || u.Scheme != "https" || u.User != nil || u.Hostname() == "" {
			return ""
		}
		port := "443"
		if rawPort := u.Port(); rawPort != "" {
			n, err := strconv.ParseUint(rawPort, 10, 16)
			if err != nil {
				return ""
			}
			port = strconv.FormatUint(n, 10)
		}
		host := u.Hostname()
		if ip, err := netip.ParseAddr(host); err == nil {
			host = ip.String()
		} else if strings.ContainsFunc(host, func(c rune) bool { return c >= 128 }) {
			host, err = idna.Lookup.ToASCII(host)
			if err != nil {
				return ""
			}
		} else {
			host = strings.ToLower(host)
		}
		return net.JoinHostPort(host, port)
	}
	origin := endpoint(public)
	return origin != "" && origin == endpoint(root)
}

func newStore(d Destination, secret string, public string) (*store, error) {
	if err := d.validate(); err != nil {
		return nil, err
	}
	instance := d.Kind == "instance"
	style := true
	if instance {
		d.Endpoint = os.Getenv("MONKEYAI_S3_ENDPOINT")
		d.Region = os.Getenv("MONKEYAI_S3_REGION")
		if d.Region == "" {
			d.Region = "us-east-1"
		}
		d.Access = os.Getenv("MONKEYAI_S3_ACCESS_KEY")
		secret = os.Getenv("MONKEYAI_S3_SECRET_KEY")
		d.Bucket = publicBucket
		d.Prefix = "releases"
		d.Root = strings.TrimRight(public, "/") + "/client-objects/"
		style = os.Getenv("MONKEYAI_S3_FORCE_PATH_STYLE") != "false"
		if root := os.Getenv("MONKEYAI_CLIENT_DOWNLOAD_ROOT"); root != "" {
			d.Root = root
		} else if d.Endpoint != "http://rustfs:9000" {
			return nil, errors.New("非内置存储需设置 MONKEYAI_CLIENT_DOWNLOAD_ROOT 或配置第三方 OSS")
		}
	}
	if !validEndpoint(d.Root, true) || !strings.HasSuffix(d.Root, "/") || d.Access == "" || secret == "" || d.Endpoint == "" {
		return nil, errors.New("客户端下载需要有效的 HTTPS 根地址和写入凭据")
	}
	client := &http.Client{Transport: http.DefaultTransport, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	c := s3.NewFromConfig(aws.Config{Region: d.Region, HTTPClient: client, Credentials: credentials.NewStaticCredentialsProvider(d.Access, secret, "")}, func(o *s3.Options) {
		o.BaseEndpoint = &d.Endpoint
		o.UsePathStyle = style
		o.RequestChecksumCalculation = aws.RequestChecksumCalculationWhenRequired
	})
	s := &store{api: c, bucket: d.Bucket, prefix: d.Prefix, root: d.Root, instance: instance}
	if instance && sameDownloadOrigin(public, d.Root) {
		s.probeCA = os.Getenv("MONKEYAI_INSTANCE_DOWNLOAD_CA")
	}
	return s, nil
}
func (s *store) prepare(ctx context.Context) error {
	if !s.instance {
		return nil
	}
	_, err := s.api.HeadBucket(ctx, &s3.HeadBucketInput{Bucket: &s.bucket})
	if err == nil {
		return nil
	}
	if _, ok := errors.AsType[*types.NotFound](err); !ok {
		return err
	}
	if _, err = s.api.CreateBucket(ctx, &s3.CreateBucketInput{Bucket: &s.bucket}); err != nil {
		return err
	}
	policy := fmt.Sprintf(`{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":"*","Action":"s3:GetObject","Resource":"arn:aws:s3:::%s/releases/*"}]}`, s.bucket)
	_, err = s.api.PutBucketPolicy(ctx, &s3.PutBucketPolicyInput{Bucket: &s.bucket, Policy: &policy})
	return err
}
func (s *store) put(ctx context.Context, key string, r io.ReadSeeker, n int64, cache string) error {
	k := path.Join(s.prefix, key)
	_, err := s.api.PutObject(ctx, &s3.PutObjectInput{Bucket: &s.bucket, Key: &k, Body: r, ContentLength: &n, CacheControl: &cache, ContentType: aws.String("application/octet-stream"), ContentDisposition: aws.String("attachment")})
	return err
}
func (s *store) remove(ctx context.Context, key string) error {
	k := path.Join(s.prefix, key)
	_, err := s.api.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: &s.bucket, Key: &k})
	return err
}

// 只记录已知阶段、错误分类和状态码，不回显可能携带凭据的上游错误或 URL。
func storageFailure(ctx context.Context, phase, code string, cause error, status int) error {
	if ctx.Err() != nil {
		return ctx.Err()
	}
	var mismatch x509.HostnameError
	var untrusted x509.UnknownAuthorityError
	var invalid x509.CertificateInvalidError
	var dns *net.DNSError
	var network net.Error
	switch {
	case errors.As(cause, &mismatch):
		code = "client_storage_tls_name"
	case errors.As(cause, &untrusted):
		code = "client_storage_tls_authority"
	case errors.As(cause, &invalid):
		code = "client_storage_tls_invalid"
	case errors.As(cause, &dns):
		code = "client_storage_dns"
	case errors.As(cause, &network) && network.Timeout():
		code = "client_storage_timeout"
	}
	var upstream interface{ HTTPStatusCode() int }
	if errors.As(cause, &upstream) {
		status = upstream.HTTPStatusCode()
	}
	logging.Bind(ctx, slog.String("module", "clientdist"), slog.String("phase", phase))
	if status != 0 {
		logging.Bind(ctx, slog.Int("upstream_status", status))
	}
	return resource.InvalidCode(code, "")
}

func (s *store) probe(ctx context.Context) (result error) {
	if err := s.prepare(ctx); err != nil {
		return storageFailure(ctx, "prepare_bucket", "client_storage_bucket", err, 0)
	}
	key := resource.ID() + "/probe"
	sample := []byte(rand.Text())
	if err := s.put(ctx, key, bytes.NewReader(sample), int64(len(sample)), "no-store"); err != nil {
		return storageFailure(ctx, "write_probe", "client_storage_write", err, 0)
	}
	defer func() {
		clean, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
		defer cancel()
		if err := s.remove(clean, key); err != nil && result == nil {
			result = storageFailure(ctx, "cleanup_probe", "client_storage_cleanup", err, 0)
		}
	}()
	return probe(ctx, s.root+key, sample, s.probeCA)
}

// 仅为直连匿名探测创建传输；代理、自定义握手与带凭据的写入不使用实例 CA。
func probeTransport(r *http.Request, caFile string) (*http.Transport, error) {
	base, ok := http.DefaultTransport.(*http.Transport)
	_, ipErr := netip.ParseAddr(r.URL.Hostname())
	if !ok || ipErr != nil && caFile == "" {
		return nil, nil
	}
	tr := base.Clone()
	cfg := tr.TLSClientConfig
	if cfg == nil {
		cfg = &tls.Config{}
		tr.TLSClientConfig = cfg
	}
	if cfg.InsecureSkipVerify || len(cfg.Certificates) != 0 || cfg.GetClientCertificate != nil {
		return nil, errors.New("匿名探测需要无客户端凭据且启用证书验证的传输")
	}
	if tr.DialTLSContext != nil || tr.DialTLS != nil || cfg.VerifyConnection != nil || cfg.VerifyPeerCertificate != nil || cfg.ServerName != "" {
		return nil, nil
	}
	if tr.Proxy != nil {
		proxy, err := tr.Proxy(r)
		if err != nil || proxy != nil {
			return nil, err
		}
		tr.Proxy = nil
	}
	if caFile != "" {
		data, err := os.ReadFile(caFile)
		if err != nil {
			return nil, err
		}
		if cfg.RootCAs == nil {
			cfg.RootCAs, err = x509.SystemCertPool()
			if err != nil {
				return nil, err
			}
		} else {
			cfg.RootCAs = cfg.RootCAs.Clone()
		}
		if !cfg.RootCAs.AppendCertsFromPEM(data) {
			return nil, errors.New("实例下载 CA 不是有效的 PEM 证书")
		}
	}
	cfg.ClientSessionCache = nil
	if ipErr != nil {
		return tr, nil
	}
	cfg.InsecureSkipVerify = true // 仅省略 IP 名称，证书链在握手内验证。
	cfg.VerifyConnection = func(cs tls.ConnectionState) error {
		if len(cs.PeerCertificates) == 0 {
			return errors.New("下载端点未提供证书")
		}
		opts := x509.VerifyOptions{Roots: cfg.RootCAs, Intermediates: x509.NewCertPool(), KeyUsages: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}
		if cfg.Time != nil {
			opts.CurrentTime = cfg.Time()
		}
		for _, cert := range cs.PeerCertificates[1:] {
			opts.Intermediates.AddCert(cert)
		}
		_, err := cs.PeerCertificates[0].Verify(opts)
		return err
	}
	return tr, nil
}
func probe(ctx context.Context, address string, sample []byte, caFile string) error {
	if !validEndpoint(address, true) {
		return storageFailure(ctx, "download_config", "client_storage_config", nil, 0)
	}
	c := http.Client{Timeout: 10 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	for _, method := range []string{"HEAD", "GET", "range"} {
		phase := "download_" + strings.ToLower(method)
		verb := method
		if verb == "range" {
			verb = "GET"
		}
		r, err := http.NewRequestWithContext(ctx, verb, address, nil)
		if err != nil {
			return storageFailure(ctx, phase, "client_storage_config", err, 0)
		}
		if method == "HEAD" {
			tr, err := probeTransport(r, caFile)
			if err != nil {
				return storageFailure(ctx, phase, "client_storage_config", err, 0)
			}
			if tr != nil {
				defer tr.CloseIdleConnections()
				c.Transport = tr
			}
		}
		status := 200
		n := int64(len(sample))
		if method == "range" {
			r.Header.Set("Range", "bytes=0-0")
			status = 206
			n = 1
		}
		res, err := c.Do(r)
		if err != nil {
			return storageFailure(ctx, phase, "client_storage_connect", err, 0)
		}
		b, err := io.ReadAll(io.LimitReader(res.Body, int64(len(sample))+1))
		res.Body.Close()
		if err != nil || res.StatusCode != status || res.ContentLength != n || method != "HEAD" && !bytes.Equal(b, sample[:n]) || method == "range" && res.Header.Get("Content-Range") != fmt.Sprintf("bytes 0-0/%d", len(sample)) {
			code := "client_storage_read"
			if method == "range" {
				code = "client_storage_range"
			}
			return storageFailure(ctx, phase, code, err, res.StatusCode)
		}
	}
	return nil
}
func (s *store) upload(ctx context.Context, id string, p *Package, onWrite func(string)) error {
	for _, f := range p.Manifest.Dist.Files {
		rel := strings.TrimPrefix(f.Path, objects)
		key := id + "/" + rel
		err := func() error {
			src, e := p.entries[f.Path].Open()
			if e != nil {
				return e
			}
			defer src.Close()
			tmp, e := os.CreateTemp("", "client-release-*")
			if e != nil {
				return e
			}
			defer os.Remove(tmp.Name())
			defer tmp.Close()
			n, e := io.Copy(tmp, src)
			if e != nil {
				return e
			}
			if _, e = tmp.Seek(0, 0); e != nil {
				return e
			}
			cache := "public, max-age=31536000, immutable"
			if strings.HasSuffix(rel, ".json") || strings.HasSuffix(rel, ".yml") {
				cache = "public, max-age=60"
			}
			return s.put(ctx, key, tmp, n, cache)
		}()
		if err != nil {
			return err
		}
		onWrite(key)
	}
	return nil
}
func secretBinding(d Destination) []byte { b, _ := json.Marshal(d); return b }
