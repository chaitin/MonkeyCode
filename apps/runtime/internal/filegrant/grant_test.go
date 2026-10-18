// [INPUT]: 依赖确定性 Ed25519 密钥、文件凭据与跨语言样例。
// [OUTPUT]: 验证范围、用途、签名、严格编码和有界时钟偏差。
// [POS]: 文件授权契约回归；验签通过不代表控制面授权仍然有效。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package filegrant

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
)

func fixture() (Claims, ed25519.PrivateKey, time.Time) {
	key := ed25519.NewKeyFromSeed(make([]byte, ed25519.SeedSize))
	now := time.Date(2026, 10, 13, 0, 0, 0, 0, time.UTC)
	c := Claims{Auth: access.Authority{ServerID: "10000000-0000-4000-8000-000000000001", OwnerID: "10000000-0000-4000-8000-000000000002", MachineID: "10000000-0000-4000-8000-000000000003", ConnectionID: "10000000-0000-4000-8000-000000000004", ClientGrantID: "10000000-0000-4000-8000-000000000005", GrantVersion: 2, AccessVersion: 3, Epoch: 4, Scopes: []string{access.FilesRead, access.SessionRead}}, SessionID: "session", Path: "结果/photo #1.png", Purpose: Resource, IssuedAt: uint64(now.UnixMilli()), ExpiresAt: uint64(now.Add(MaxTTL).UnixMilli())}
	return c, key, now
}

func TestFileGrantBindsExactPathAndCurrentAuthorization(t *testing.T) {
	c, key, now := fixture()
	token, err := Sign(c, key)
	if err != nil {
		t.Fatal(err)
	}
	got, err := Verify(token, key.Public().(ed25519.PublicKey))
	if err != nil || got.CheckTime(now) != nil {
		t.Fatalf("verify: %+v %v", got, err)
	}
	if !got.Allows(c.Auth, "GET", c.Path) || !got.Allows(c.Auth, "HEAD", c.Path) {
		t.Fatal("signed path rejected")
	}
	for _, path := range []string{"结果/photo #2.png", c.Path + "/child", "other/" + c.Path} {
		if got.Allows(c.Auth, "GET", path) {
			t.Fatalf("path escaped: %s", path)
		}
	}
	if got.Allows(c.Auth, "POST", c.Path) {
		t.Fatal("grant allowed a write")
	}
	changed := c.Auth
	changed.AccessVersion++
	if got.Allows(changed, "GET", c.Path) {
		t.Fatal("permission version ignored")
	}
	changed = c.Auth
	changed.ConnectionID = "10000000-0000-4000-8000-000000000006"
	if got.Allows(changed, "GET", c.Path) {
		t.Fatal("connection identity ignored")
	}
	other := make([]byte, 32)
	other[0] = 1
	if _, err := Verify(token, ed25519.NewKeyFromSeed(other).Public().(ed25519.PublicKey)); err == nil {
		t.Fatal("wrong key accepted")
	}
}

func TestGrantRejectsAlteredClaimsAndOtherSigningPurposes(t *testing.T) {
	c, key, _ := fixture()
	token, err := Sign(c, key)
	if err != nil {
		t.Fatal(err)
	}
	parts := strings.Split(token, ".")
	data, _ := base64.RawURLEncoding.DecodeString(parts[1])
	altered := strings.Replace(string(data), `"resource"`, `"download"`, 1)
	for _, body := range []string{altered, strings.Replace(string(data), `"version":1`, `"version":1,"version":1`, 1), " " + string(data), strings.Replace(string(data), `"version":1`, `"version":1.0`, 1)} {
		forged := Prefix + "." + base64.RawURLEncoding.EncodeToString([]byte(body)) + "." + parts[2]
		if _, err := Verify(forged, key.Public().(ed25519.PublicKey)); err == nil {
			t.Fatal("altered grant accepted")
		}
	}
	signature := ed25519.Sign(key, append([]byte("monkeyai.access.lease.v1\n"), data...))
	if _, err := Verify(Prefix+"."+parts[1]+"."+base64.RawURLEncoding.EncodeToString(signature), key.Public().(ed25519.PublicKey)); err == nil {
		t.Fatal("signing purpose confused")
	}
	for _, raw := range []string{"session.123.signature", token + "=", strings.Repeat("a", MaxTokenBytes+1)} {
		if _, err := Inspect(raw); err == nil {
			t.Fatal("malformed grant accepted")
		}
	}
}

func TestGrantTimeAndPathBoundaries(t *testing.T) {
	c, key, now := fixture()
	token, _ := Sign(c, key)
	got, _ := Verify(token, key.Public().(ed25519.PublicKey))
	if err := got.CheckTime(now.Add(-MaxClockSkew)); err != nil {
		t.Fatal(err)
	}
	if err := got.CheckTime(now.Add(-MaxClockSkew - time.Millisecond)); err == nil {
		t.Fatal("future grant accepted")
	}
	if err := got.CheckTime(now.Add(MaxTTL + MaxClockSkew)); !errors.Is(err, ErrExpired) {
		t.Fatalf("expiry: %v", err)
	}
	c.ExpiresAt++
	if _, err := Sign(c, key); err == nil {
		t.Fatal("excess lifetime accepted")
	}
	for _, path := range []string{"../secret", "a/../secret", "/secret", `a\secret`, "C:/secret", "a//b"} {
		c, _, _ := fixture()
		c.Path = path
		if _, err := Sign(c, key); err == nil {
			t.Fatalf("unsafe path accepted: %s", path)
		}
	}
	path := "目录/name%2f #.png"
	decoded, err := DecodePath(EscapePath(path))
	if err != nil || decoded != path {
		t.Fatalf("literal percent changed: %q %v", decoded, err)
	}
	for _, raw := range []string{"a%2fb", "a%5cb", "%2e%2e/a", "a//b", "a/%00"} {
		_, err := DecodePath(raw)
		if err == nil {
			t.Fatalf("encoded path accepted: %q", raw)
		}
	}
}

func TestIndependentNodeGrantVector(t *testing.T) {
	data, err := os.ReadFile("../../../../packages/contract/vectors/file-grants.json")
	if err != nil {
		t.Fatal(err)
	}
	var vector struct {
		Seed      string `json:"seed"`
		PublicKey string `json:"publicKey"`
		Token     string `json:"token"`
		Claims    Claims `json:"claims"`
	}
	if err := json.Unmarshal(data, &vector); err != nil {
		t.Fatal(err)
	}
	seed, err := base64.RawURLEncoding.DecodeString(vector.Seed)
	if err != nil {
		t.Fatal(err)
	}
	key := ed25519.NewKeyFromSeed(seed)
	if base64.RawURLEncoding.EncodeToString(key.Public().(ed25519.PublicKey)) != vector.PublicKey {
		t.Fatal("public key differs")
	}
	token, err := Sign(vector.Claims, key)
	if err != nil || token != vector.Token {
		t.Fatalf("Node/Go grant differs: %v", err)
	}
	if _, err := Verify(vector.Token, key.Public().(ed25519.PublicKey)); err != nil {
		t.Fatal(err)
	}
}
