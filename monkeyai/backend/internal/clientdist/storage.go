package clientdist

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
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
	"io"
	"net/http"
	"net/url"
	"os"
	"path"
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
	if instance && d.Root == strings.TrimRight(public, "/")+"/client-objects/" {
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
func (s *store) probe(ctx context.Context) (result error) {
	if err := s.prepare(ctx); err != nil {
		return err
	}
	key := resource.ID() + "/probe"
	sample := []byte("client-update")
	if err := s.put(ctx, key, bytes.NewReader(sample), int64(len(sample)), "no-store"); err != nil {
		return err
	}
	defer func() {
		clean, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
		defer cancel()
		result = errors.Join(result, s.remove(clean, key))
	}()
	return probe(ctx, s.root+key, sample, s.probeCA)
}
func probe(ctx context.Context, address string, sample []byte, caFile string) error {
	c := http.Client{Timeout: 10 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	if caFile != "" {
		pem, err := os.ReadFile(caFile)
		if err != nil {
			return err
		}
		roots, err := x509.SystemCertPool()
		if err != nil {
			return err
		}
		if !roots.AppendCertsFromPEM(pem) {
			return errors.New("实例下载 CA 格式无效")
		}
		tr := &http.Transport{Proxy: http.ProxyFromEnvironment, TLSClientConfig: &tls.Config{MinVersion: tls.VersionTLS12, RootCAs: roots}}
		defer tr.CloseIdleConnections()
		c.Transport = tr
	}
	for _, method := range []string{"HEAD", "GET", "range"} {
		verb := method
		if verb == "range" {
			verb = "GET"
		}
		r, err := http.NewRequestWithContext(ctx, verb, address, nil)
		if err != nil {
			return err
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
			return err
		}
		b, err := io.ReadAll(io.LimitReader(res.Body, int64(len(sample))+1))
		res.Body.Close()
		if err != nil || res.StatusCode != status || res.ContentLength != n || method != "HEAD" && !bytes.Equal(b, sample[:n]) || method == "range" && res.Header.Get("Content-Range") != fmt.Sprintf("bytes 0-0/%d", len(sample)) {
			return fmt.Errorf("下载地址的 %s 响应不符合匿名下载要求", method)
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
