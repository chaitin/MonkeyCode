// [INPUT]: 依赖已确认 server 发现的 Ed25519 公钥和固定用途的授权消息。
// [OUTPUT]: 提供有界签名消息编码、验签与公钥替换。
// [POS]: 访问授权的密码边界；签名覆盖原始载荷字节，类型与发行方另行校验。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package access

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"strings"
	"sync"

	"github.com/chaitin/MonkeyAI/runtime/internal/tunnel"
)

const signedLimit = 16 * 1024
const signingPrefix = "monkeyai.access.signed.v1."

type signedPayload interface{ Validate() error }

// Sign 的紧凑格式是 base64url(JSON) + "." + base64url(Ed25519(prefix + 第一段))。
func Sign(message signedPayload, key ed25519.PrivateKey) (string, error) {
	if len(key) != ed25519.PrivateKeySize || message.Validate() != nil {
		return "", ErrMessage
	}
	data, err := json.Marshal(message)
	if err != nil || len(data) > signedLimit/2 {
		return "", ErrMessage
	}
	payload := base64.RawURLEncoding.EncodeToString(data)
	sig := ed25519.Sign(key, []byte(signingPrefix+payload))
	return payload + "." + base64.RawURLEncoding.EncodeToString(sig), nil
}

type Verifier struct {
	issuer string
	mu     sync.RWMutex
	keys   map[string]ed25519.PublicKey
}

func NewVerifier(issuer string, keys []SigningKey) (*Verifier, error) {
	if !validIssuer(issuer) {
		return nil, ErrIdentity
	}
	v := &Verifier{issuer: issuer}
	if err := v.ReplaceKeys(keys); err != nil {
		return nil, err
	}
	return v, nil
}

// ReplaceKeys 只接受同一已确认 issuer 的发现结果；先验证全部内容，再整体替换。
func (v *Verifier) ReplaceKeys(keys []SigningKey) error {
	if len(keys) == 0 || len(keys) > 8 {
		return ErrMessage
	}
	prepared := make(map[string]ed25519.PublicKey, len(keys))
	for _, key := range keys {
		data, ok := rawBase64(key.PublicKey, ed25519.PublicKeySize)
		if !ok || key.Algorithm != "Ed25519" || !keyIDPattern.MatchString(key.ID) || prepared[key.ID] != nil {
			return ErrMessage
		}
		prepared[key.ID] = ed25519.PublicKey(data)
	}
	v.mu.Lock()
	v.keys = prepared
	v.mu.Unlock()
	return nil
}

func (v *Verifier) verify(encoded string, message signedPayload) error {
	if len(encoded) == 0 || len(encoded) > signedLimit {
		return ErrMessage
	}
	payload, signature, ok := strings.Cut(encoded, ".")
	if !ok {
		return ErrMessage
	}
	data, err := base64.RawURLEncoding.Strict().DecodeString(payload)
	sig, ok := rawBase64(signature, ed25519.SignatureSize)
	if err != nil || !ok || base64.RawURLEncoding.EncodeToString(data) != payload || tunnel.Decode(data, message) != nil || message.Validate() != nil {
		return ErrMessage
	}
	var issuer, keyID string
	switch value := message.(type) {
	case *Assertion:
		issuer, keyID = value.Issuer, value.KeyID
	case *LeaseUpdate:
		issuer, keyID = value.Issuer, value.KeyID
	case *Revocation:
		issuer, keyID = value.Issuer, value.KeyID
	default:
		return ErrMessage
	}
	if issuer != v.issuer {
		return ErrIdentity
	}
	v.mu.RLock()
	key := v.keys[keyID]
	v.mu.RUnlock()
	if len(key) != ed25519.PublicKeySize || !ed25519.Verify(key, []byte(signingPrefix+payload), sig) {
		return ErrSignature
	}
	return nil
}

func (v *Verifier) Assertion(encoded string) (Assertion, error) {
	var out Assertion
	if err := v.verify(encoded, &out); err != nil {
		return Assertion{}, err
	}
	return out, nil
}
func (v *Verifier) Lease(encoded string) (LeaseUpdate, error) {
	var out LeaseUpdate
	if err := v.verify(encoded, &out); err != nil {
		return LeaseUpdate{}, err
	}
	return out, nil
}
func (v *Verifier) Revocation(encoded string) (Revocation, error) {
	var out Revocation
	if err := v.verify(encoded, &out); err != nil {
		return Revocation{}, err
	}
	return out, nil
}
