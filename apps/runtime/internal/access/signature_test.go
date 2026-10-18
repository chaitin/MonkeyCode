// [INPUT]: 依赖真实签名、严格解码与公钥轮换。
// [OUTPUT]: 验证签名用途、发行方、字段别名与未知公钥均不能绕过授权。
// [POS]: 授权消息的输入边界回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package access

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSignedMessagesRejectTamperingAndDifferentPurposes(t *testing.T) {
	f := fixture(t)
	encoded := f.assertion(t, f.auth)
	if _, err := f.verifier.Assertion(encoded); err != nil {
		t.Fatal(err)
	}
	if _, err := f.verifier.Lease(encoded); err == nil {
		t.Fatal("assertion accepted as lease")
	}
	payload, _, _ := strings.Cut(encoded, ".")
	data, _ := base64.RawURLEncoding.DecodeString(payload)
	for _, invalid := range []string{
		strings.Replace(string(data), `"type":`, `"TYPE":`, 1),
		strings.TrimSuffix(string(data), "}") + `,"role":"capability"}`,
		strings.TrimSuffix(string(data), "}") + `,"type":"` + AssertionType + `"}`,
		strings.Replace(string(data), `"session:read"`, `null`, 1),
		strings.Replace(string(data), `"session:read"`, `"\ud800"`, 1),
	} {
		body := base64.RawURLEncoding.EncodeToString([]byte(invalid))
		sig := ed25519.Sign(f.key, []byte(signingPrefix+body))
		if _, err := f.verifier.Assertion(body + "." + base64.RawURLEncoding.EncodeToString(sig)); err == nil {
			t.Fatal("noncanonical signed structure accepted")
		}
	}
	_, other, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	sig := ed25519.Sign(other, []byte(signingPrefix+payload))
	if _, err := f.verifier.Assertion(payload + "." + base64.RawURLEncoding.EncodeToString(sig)); !errors.Is(err, ErrSignature) {
		t.Fatal(err)
	}
	if _, err := f.verifier.Assertion(strings.Repeat("x", signedLimit+1)); !errors.Is(err, ErrMessage) {
		t.Fatal(err)
	}
}

func TestSigningKeyReplacementIsValidatedAtomically(t *testing.T) {
	f := fixture(t)
	encoded := f.assertion(t, f.auth)
	bad := []SigningKey{{ID: "bad", Algorithm: "none", PublicKey: "not-a-key"}}
	if err := f.verifier.ReplaceKeys(bad); err == nil {
		t.Fatal("invalid key accepted")
	}
	if _, err := f.verifier.Assertion(encoded); err != nil {
		t.Fatal("failed rotation discarded good keys")
	}
	pub, _, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.verifier.ReplaceKeys([]SigningKey{{ID: "new", Algorithm: "Ed25519", PublicKey: base64.RawURLEncoding.EncodeToString(pub)}}); err != nil {
		t.Fatal(err)
	}
	if _, err := f.verifier.Assertion(encoded); !errors.Is(err, ErrSignature) {
		t.Fatal("retired key remained usable", err)
	}
}

func TestIndependentNodeAccessSignatureVectors(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "packages", "contract", "vectors", "access.json"))
	if err != nil {
		t.Fatal(err)
	}
	var vectors []struct {
		Name    string          `json:"name"`
		Issuer  string          `json:"issuer"`
		Key     SigningKey      `json:"key"`
		Encoded string          `json:"encoded"`
		Message json.RawMessage `json:"message"`
	}
	if err := json.Unmarshal(data, &vectors); err != nil {
		t.Fatal(err)
	}
	if len(vectors) != 5 {
		t.Fatal("missing authorization vectors")
	}
	for _, vector := range vectors {
		t.Run(vector.Name, func(t *testing.T) {
			verifier, err := NewVerifier(vector.Issuer, []SigningKey{vector.Key})
			if err != nil {
				t.Fatal(err)
			}
			var kind struct {
				Type string `json:"type"`
			}
			if json.Unmarshal(vector.Message, &kind) != nil {
				t.Fatal("invalid vector")
			}
			switch kind.Type {
			case AssertionType:
				_, err = verifier.Assertion(vector.Encoded)
			case LeaseType:
				_, err = verifier.Lease(vector.Encoded)
			case RevocationType:
				_, err = verifier.Revocation(vector.Encoded)
			default:
				t.Fatal("unknown vector purpose")
			}
			if err != nil {
				t.Fatal(err)
			}
		})
	}
}
