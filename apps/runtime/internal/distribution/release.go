// [INPUT]: 依赖构建内嵌下载根、Ed25519 公钥和发行脚本生成的签名信封。
// [OUTPUT]: 按运行架构核验 Linux x64/arm64 索引与文件名，仅返回同架构的下载目标。
// [POS]: 独立发行的读取边界；不读取 OAuth，不跟随重定向，不启停执行服务。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package distribution

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/x509"
	"debug/elf"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"runtime"
	"strings"
	"time"
)

var (
	ErrNotConfigured = errors.New("runtime_updates_not_configured")
	ErrNotPublished  = errors.New("runtime_update_not_published")
	ErrInvalid       = errors.New("runtime_update_invalid_release")
	ErrExpired       = errors.New("runtime_update_expired")
	ErrDownload      = errors.New("runtime_update_download_failed")
	versionPattern   = regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+$`)
	idPattern        = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
	digestPattern    = regexp.MustCompile(`^[a-f0-9]{64}$`)
)

type Source struct {
	Base string            `json:"base"`
	Keys map[string]string `json:"keys"`
}

type Candidate struct {
	RuntimeRevision string
	EngineRevision  string
	Version         string
	URL             string
	Size            int64
	SHA256          string
}

type artifact struct {
	OS     string `json:"os"`
	Arch   string `json:"arch"`
	Path   string `json:"path"`
	Size   int64  `json:"size"`
	SHA256 string `json:"sha256"`
}
type manifest struct {
	Schema          int        `json:"schema"`
	Version         string     `json:"version"`
	RuntimeRevision string     `json:"runtimeRevision"`
	EngineRevision  string     `json:"engineRevision"`
	CreatedAt       time.Time  `json:"createdAt"`
	ExpiresAt       time.Time  `json:"expiresAt"`
	Artifacts       []artifact `json:"artifacts"`
}
type envelope struct {
	KeyID     string `json:"keyId"`
	Payload   string `json:"payload"`
	Signature string `json:"signature"`
}

// 发行目录沿用 x64 命名；Go 的 amd64 只在此边界转换。
func targetArchitecture(goarch string) (string, elf.Machine, error) {
	switch goarch {
	case "amd64":
		return "x64", elf.EM_X86_64, nil
	case "arm64":
		return "arm64", elf.EM_AARCH64, nil
	default:
		return "", elf.EM_NONE, ErrInvalid
	}
}

func publicKey(value string) (ed25519.PublicKey, error) {
	block, rest := pem.Decode([]byte(value))
	if block == nil || block.Type != "PUBLIC KEY" || len(bytes.TrimSpace(rest)) != 0 {
		return nil, ErrInvalid
	}
	parsed, err := x509.ParsePKIXPublicKey(block.Bytes)
	key, ok := parsed.(ed25519.PublicKey)
	if err != nil || !ok {
		return nil, ErrInvalid
	}
	return key, nil
}

func (s Source) Validate() error {
	if s.Base != "" {
		u, err := url.Parse(s.Base)
		if err != nil || u.Hostname() == "" || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || !strings.HasSuffix(u.Path, "/") {
			return ErrInvalid
		}
	}
	if len(s.Keys) > 32 {
		return ErrInvalid
	}
	for id, value := range s.Keys {
		if !idPattern.MatchString(id) {
			return ErrInvalid
		}
		if _, err := publicKey(value); err != nil {
			return err
		}
	}
	return nil
}

func decode(data []byte, value any) error {
	reader := json.NewDecoder(bytes.NewReader(data))
	reader.DisallowUnknownFields()
	if reader.Decode(value) != nil || reader.Decode(new(any)) != io.EOF {
		return ErrInvalid
	}
	return nil
}

func canonicalBase64(value string, limit int) ([]byte, error) {
	if len(value) > (limit+2)/3*4 {
		return nil, ErrInvalid
	}
	data, err := base64.StdEncoding.Strict().DecodeString(value)
	if err != nil || len(data) > limit || base64.StdEncoding.EncodeToString(data) != value {
		return nil, ErrInvalid
	}
	return data, nil
}

func (s Source) Verify(data []byte, now time.Time) (Candidate, error) {
	if err := s.Validate(); err != nil {
		return Candidate{}, err
	}
	if s.Base == "" || len(s.Keys) == 0 {
		return Candidate{}, ErrNotConfigured
	}
	var signed envelope
	if len(data) > 96*1024 || decode(data, &signed) != nil {
		return Candidate{}, ErrInvalid
	}
	key, err := publicKey(s.Keys[signed.KeyID])
	if err != nil {
		return Candidate{}, ErrInvalid
	}
	payload, err := canonicalBase64(signed.Payload, 64*1024)
	if err != nil {
		return Candidate{}, err
	}
	signature, err := canonicalBase64(signed.Signature, ed25519.SignatureSize)
	if err != nil || !ed25519.Verify(key, payload, signature) {
		return Candidate{}, ErrInvalid
	}
	var value manifest
	if decode(payload, &value) != nil || value.Schema != 1 || !versionPattern.MatchString(value.Version) || value.RuntimeRevision == "" || value.EngineRevision == "" || len(value.Artifacts) != 1 || value.CreatedAt.IsZero() || value.CreatedAt.After(now.Add(5*time.Minute)) || !value.ExpiresAt.After(value.CreatedAt) || value.ExpiresAt.Sub(value.CreatedAt) > 180*24*time.Hour {
		return Candidate{}, ErrInvalid
	}
	if !now.Before(value.ExpiresAt) {
		return Candidate{}, ErrExpired
	}
	a := value.Artifacts[0]
	arch, _, err := targetArchitecture(runtime.GOARCH)
	if err != nil || a.OS != "linux" || a.Arch != arch || a.Path != "linux/"+arch+"/monkeyai-runtime-"+value.Version+"-linux-"+arch || a.Size <= 0 || a.Size > 1<<30 || !digestPattern.MatchString(a.SHA256) {
		return Candidate{}, ErrInvalid
	}
	return Candidate{Version: value.Version, URL: s.Base + a.Path, Size: a.Size, SHA256: a.SHA256, RuntimeRevision: value.RuntimeRevision, EngineRevision: value.EngineRevision}, nil
}

func request(ctx context.Context, target, accept string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return nil, ErrDownload
	}
	req.Header.Set("Accept", accept)
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Do(req)
	if err != nil {
		return nil, ErrDownload
	}
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		if res.StatusCode == http.StatusNotFound {
			return nil, ErrNotPublished
		}
		return nil, ErrDownload
	}
	return res, nil
}

func (s Source) Latest(ctx context.Context) (Candidate, error) {
	if err := s.Validate(); err != nil {
		return Candidate{}, err
	}
	if s.Base == "" || len(s.Keys) == 0 {
		return Candidate{}, ErrNotConfigured
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	arch, _, err := targetArchitecture(runtime.GOARCH)
	if err != nil {
		return Candidate{}, err
	}
	res, err := request(ctx, s.Base+"linux/"+arch+"/latest.json", "application/json")
	if err != nil {
		return Candidate{}, err
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, 96*1024+1))
	if err != nil {
		return Candidate{}, ErrDownload
	}
	return s.Verify(data, time.Now())
}
