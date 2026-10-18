// [INPUT]: 依赖设备身份、访问授权结构、严格 JSON 和 Ed25519。
// [OUTPUT]: 提供精确文件范围的签名、验签、时间校验及 URL 路径校验。
// [POS]: 远程文件凭据契约；设备签名不能替代控制面的当前授权核验。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package filegrant

import (
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/tunnel"
)

const (
	Type            = "monkeyai.file-grant.v1"
	Prefix          = "fg1"
	MaxTTL          = 5 * time.Minute
	MaxClockSkew    = 5 * time.Second
	MaxTokenBytes   = 12 * 1024
	MaxPayloadBytes = 8 * 1024
	Resource        = "resource"
	Download        = "download"
)

var (
	ErrInvalid = errors.New("invalid_file_grant")
	ErrExpired = errors.New("file_grant_expired")
	ErrScope   = errors.New("file_grant_scope_mismatch")
)

type Claims struct {
	Type      string           `json:"type"`
	Version   uint64           `json:"version"`
	KeyID     string           `json:"key_id"`
	Auth      access.Authority `json:"authorization"`
	SessionID string           `json:"session_id"`
	Path      string           `json:"path"`
	Purpose   string           `json:"purpose"`
	IssuedAt  uint64           `json:"issued_at"`
	ExpiresAt uint64           `json:"expires_at"`
}

func KeyID(public ed25519.PublicKey) string {
	sum := sha256.Sum256(public)
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func (c Claims) FileRef() device.FileRef {
	return device.FileRef{Identity: c.Auth.Identity(), SessionID: c.SessionID, Path: c.Path}
}

func (c Claims) Validate() error {
	if c.Type != Type || c.Version != 1 || c.Auth.Validate() != nil || (c.Purpose != Resource && c.Purpose != Download) || !utf8.ValidString(c.Path) {
		return ErrInvalid
	}
	key, err := base64.RawURLEncoding.Strict().DecodeString(c.KeyID)
	if err != nil || len(key) != sha256.Size || base64.RawURLEncoding.EncodeToString(key) != c.KeyID {
		return ErrInvalid
	}
	allowed := false
	for _, scope := range c.Auth.Scopes {
		if scope == access.FilesRead {
			allowed = true
		}
	}
	if !allowed {
		return ErrScope
	}
	data, err := json.Marshal(c.FileRef())
	if err != nil {
		return ErrInvalid
	}
	if _, err := device.ParseFileRef(data); err != nil {
		return ErrInvalid
	}
	if c.IssuedAt == 0 || c.ExpiresAt <= c.IssuedAt || c.ExpiresAt > tunnel.MaxSafeInteger || c.ExpiresAt-c.IssuedAt > uint64(MaxTTL.Milliseconds()) {
		return ErrInvalid
	}
	return nil
}

func Sign(claims Claims, key ed25519.PrivateKey) (string, error) {
	if len(key) != ed25519.PrivateKeySize {
		return "", ErrInvalid
	}
	claims.Type, claims.Version, claims.KeyID = Type, 1, KeyID(key.Public().(ed25519.PublicKey))
	if err := claims.Validate(); err != nil {
		return "", err
	}
	data, err := json.Marshal(claims)
	if err != nil || len(data) > MaxPayloadBytes {
		return "", ErrInvalid
	}
	signature := ed25519.Sign(key, append([]byte(Type+"\n"), data...))
	return Prefix + "." + base64.RawURLEncoding.EncodeToString(data) + "." + base64.RawURLEncoding.EncodeToString(signature), nil
}

// Inspect 只供中转查找候选公钥。返回值未可信，不能据此选路由或返回文件。
func Inspect(token string) (Claims, error) {
	claims, _, _, err := decode(token)
	return claims, err
}

func Verify(token string, key ed25519.PublicKey) (Claims, error) {
	claims, data, signature, err := decode(token)
	if err != nil {
		return Claims{}, err
	}
	if len(key) != ed25519.PublicKeySize || claims.KeyID != KeyID(key) || !ed25519.Verify(key, append([]byte(Type+"\n"), data...), signature) {
		return Claims{}, ErrInvalid
	}
	return claims, nil
}

func decode(token string) (Claims, []byte, []byte, error) {
	var claims Claims
	if len(token) > MaxTokenBytes {
		return claims, nil, nil, ErrInvalid
	}
	parts := strings.Split(token, ".")
	if len(parts) != 3 || parts[0] != Prefix {
		return claims, nil, nil, ErrInvalid
	}
	data, err := base64.RawURLEncoding.Strict().DecodeString(parts[1])
	if err != nil || len(data) > MaxPayloadBytes || base64.RawURLEncoding.EncodeToString(data) != parts[1] {
		return claims, nil, nil, ErrInvalid
	}
	signature, err := base64.RawURLEncoding.Strict().DecodeString(parts[2])
	if err != nil || len(signature) != ed25519.SignatureSize || base64.RawURLEncoding.EncodeToString(signature) != parts[2] {
		return claims, nil, nil, ErrInvalid
	}
	if tunnel.Decode(data, &claims) != nil || claims.Validate() != nil {
		return Claims{}, nil, nil, ErrInvalid
	}
	canonical, err := json.Marshal(claims)
	if err != nil || !bytes.Equal(canonical, data) {
		return Claims{}, nil, nil, ErrInvalid
	}
	return claims, data, signature, nil
}

func (c Claims) CheckTime(now time.Time) error {
	if c.Validate() != nil {
		return ErrInvalid
	}
	n := now.UnixMilli()
	if n < 0 || int64(c.IssuedAt) > n+MaxClockSkew.Milliseconds() {
		return ErrInvalid
	}
	if n >= int64(c.ExpiresAt)+MaxClockSkew.Milliseconds() {
		return ErrExpired
	}
	return nil
}

func (c Claims) Allows(auth access.Authority, method, path string) bool {
	if method != "GET" && method != "HEAD" {
		return false
	}
	left, _ := json.Marshal(c.Auth)
	right, _ := json.Marshal(auth)
	return c.Path == path && bytes.Equal(left, right)
}

// DecodePath 每段只解码一次，拒绝编码分隔符，不能让授权检查和文件打开看到不同路径。
func DecodePath(raw string) (string, error) {
	parts := strings.Split(raw, "/")
	for i, part := range parts {
		value, err := url.PathUnescape(part)
		if err != nil || value == "" || value == "." || value == ".." || strings.ContainsAny(value, `/\`) || !utf8.ValidString(value) {
			return "", ErrScope
		}
		for _, r := range value {
			if r < 32 || r == 127 {
				return "", ErrScope
			}
		}
		parts[i] = value
	}
	return strings.Join(parts, "/"), nil
}

func EscapePath(path string) string {
	parts := strings.Split(path, "/")
	for i, part := range parts {
		parts[i] = url.PathEscape(part)
	}
	return strings.Join(parts, "/")
}
