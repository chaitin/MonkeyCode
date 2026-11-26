// [INPUT]: 依赖桌面端共用的发行契约用例、临时 Ed25519 发行密钥、真实 HTTP 服务和隔离目录。
// [OUTPUT]: 验证 x64/arm64 映射及本机架构索引，拒绝跨架构清单、错误 ELF、旧布局与损坏下载。
// [POS]: 更新链路回归；信封格式与 Node 发布脚本相同，测试不访问正式下载源。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package distribution

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"debug/elf"
	_ "embed"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

func releaseFixture(t *testing.T) (Source, manifest, []byte, func(any) []byte) {
	t.Helper()
	public, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	der, _ := x509.MarshalPKIXPublicKey(public)
	source := Source{Base: "https://download.test/runtime/", Keys: map[string]string{"test": string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: der}))}}
	binary := make([]byte, 128)
	copy(binary, []byte("\x7fELF"))
	arch, machine := "x64", byte(62)
	if runtime.GOARCH == "arm64" {
		arch, machine = "arm64", 183
	}
	binary[4], binary[5], binary[18] = 2, 1, machine
	digest := sha256.Sum256(binary)
	now := time.Now().UTC()
	value := manifest{Schema: 1, Version: "26.1019.7", RuntimeRevision: "runtime", EngineRevision: "engine", CreatedAt: now.Add(-time.Minute), ExpiresAt: now.Add(time.Hour), Artifacts: []artifact{{OS: "linux", Arch: arch, Path: "linux/" + arch + "/monkeyai-runtime-26.1019.7-linux-" + arch, Size: int64(len(binary)), SHA256: hex.EncodeToString(digest[:])}}}
	sign := func(value any) []byte {
		payload, _ := json.Marshal(value)
		data, _ := json.Marshal(envelope{KeyID: "test", Payload: base64.StdEncoding.EncodeToString(payload), Signature: base64.StdEncoding.EncodeToString(ed25519.Sign(private, payload))})
		return data
	}
	return source, value, binary, sign
}

//go:embed release-validation.json
var validationCases []byte

func TestSharedReleaseValidation(t *testing.T) {
	var fixture struct {
		Now       time.Time
		CreatedAt string
		ExpiresAt string
		Cases     []struct {
			Name, Omit, Result           string
			Envelope, Manifest, Artifact map[string]any
		}
	}
	if err := json.Unmarshal(validationCases, &fixture); err != nil {
		t.Fatal(err)
	}
	source, value, _, sign := releaseFixture(t)
	for _, tc := range fixture.Cases {
		t.Run(tc.Name, func(t *testing.T) {
			data, err := json.Marshal(value)
			if err != nil {
				t.Fatal(err)
			}
			var doc map[string]any
			if err := json.Unmarshal(data, &doc); err != nil {
				t.Fatal(err)
			}
			doc["createdAt"], doc["expiresAt"] = fixture.CreatedAt, fixture.ExpiresAt
			delete(doc, tc.Omit)
			for k, v := range tc.Manifest {
				doc[k] = v
			}
			artifact := doc["artifacts"].([]any)[0].(map[string]any)
			for k, v := range tc.Artifact {
				artifact[k] = v
			}
			signed := sign(doc)
			if tc.Envelope != nil {
				var env map[string]any
				if err := json.Unmarshal(signed, &env); err != nil {
					t.Fatal(err)
				}
				for k, v := range tc.Envelope {
					env[k] = v
				}
				signed, err = json.Marshal(env)
				if err != nil {
					t.Fatal(err)
				}
			}
			want := map[string]error{"ok": nil, "invalid": ErrInvalid, "expired": ErrExpired}
			_, err = source.Verify(signed, fixture.Now)
			if expected, ok := want[tc.Result]; !ok || !errors.Is(err, expected) {
				t.Fatalf("got %v, want %s", err, tc.Result)
			}
		})
	}
}

func TestReleaseSignatureAndBoundaries(t *testing.T) {
	source, value, _, sign := releaseFixture(t)
	if candidate, err := source.Verify(sign(value), time.Now()); err != nil || candidate.Version != value.Version || candidate.URL != source.Base+value.Artifacts[0].Path {
		t.Fatal(candidate, err)
	}
	for _, change := range []string{"unknown-key", "signature", "path", "old-layout", "wrong-version", "platform", "expired", "future", "size", "schema"} {
		t.Run(change, func(t *testing.T) {
			source, value, _, sign := releaseFixture(t)
			switch change {
			case "unknown-key":
				source.Keys = map[string]string{"other": source.Keys["test"]}
			case "path":
				value.Artifacts[0].Path = "../another-program"
			case "old-layout":
				value.Artifacts[0].Path = "26.1019.7/linux/x64/monkeyai-runtime"
			case "wrong-version":
				value.Artifacts[0].Path = "linux/x64/monkeyai-runtime-26.1019.8-linux-x64"
			case "platform":
				arch := "arm64"
				if runtime.GOARCH == "arm64" {
					arch = "x64"
				}
				value.Artifacts[0].Arch = arch
				value.Artifacts[0].Path = "linux/" + arch + "/monkeyai-runtime-" + value.Version + "-linux-" + arch
			case "expired":
				value.CreatedAt = time.Now().Add(-2 * time.Hour)
				value.ExpiresAt = time.Now().Add(-time.Hour)
			case "future":
				value.CreatedAt = time.Now().Add(time.Hour)
				value.ExpiresAt = time.Now().Add(2 * time.Hour)
			case "size":
				value.Artifacts[0].Size = 2 << 30
			case "schema":
				value.Schema = 2
			}
			data := sign(value)
			if change == "signature" {
				data = bytes.Replace(data, []byte(`"signature":"`), []byte(`"signature":"AAAA`), 1)
			}
			if _, err := source.Verify(data, time.Now()); err == nil {
				t.Fatal("accepted invalid release")
			}
		})
	}
}

func TestDownloadUsesSignedBytesAndNeverForwardsCredentials(t *testing.T) {
	for _, mode := range []string{"valid", "corrupt", "extra", "redirect", "not-published", "wrong-elf-arch"} {
		t.Run(mode, func(t *testing.T) {
			source, value, binary, sign := releaseFixture(t)
			if mode == "wrong-elf-arch" {
				binary[18] = 62
				if runtime.GOARCH == "amd64" {
					binary[18] = 183
				}
				digest := sha256.Sum256(binary)
				value.Artifacts[0].SHA256 = hex.EncodeToString(digest[:])
			}
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" {
					t.Error("update leaked credentials")
				}
				if r.URL.Path == "/runtime/linux/"+value.Artifacts[0].Arch+"/latest.json" {
					if mode == "not-published" {
						w.WriteHeader(404)
						return
					}
					_, _ = w.Write(sign(value))
					return
				}
				if r.URL.Path != "/runtime/"+value.Artifacts[0].Path {
					t.Error("unexpected update path", r.URL.Path)
					w.WriteHeader(http.StatusNotFound)
					return
				}
				if mode == "redirect" {
					http.Redirect(w, r, "/unexpected", http.StatusFound)
					return
				}
				data := append([]byte(nil), binary...)
				if mode == "corrupt" {
					data[len(data)-1] ^= 1
				}
				if mode == "extra" {
					data = append(data, 1)
				}
				_, _ = w.Write(data)
			}))
			defer server.Close()
			source.Base = server.URL + "/runtime/"
			candidate, err := source.Latest(context.Background())
			if mode == "not-published" {
				if !errors.Is(err, ErrNotPublished) {
					t.Fatal(err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			directory := t.TempDir()
			path, err := candidate.Download(context.Background(), directory)
			if mode != "valid" {
				if err == nil {
					t.Fatal("accepted corrupted or redirected program")
				}
				if _, err := os.Stat(filepath.Join(directory, "monkeyai-runtime")); !errors.Is(err, os.ErrNotExist) {
					t.Fatal("failed download survived", err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			got, _ := os.ReadFile(path)
			if !bytes.Equal(got, binary) {
				t.Fatal("download differs from signed file")
			}
			if _, err := candidate.Download(context.Background(), directory); err == nil {
				t.Fatal("overwrote an existing temporary file")
			}
		})
	}
}

func TestTargetArchitecture(t *testing.T) {
	for _, item := range []struct {
		goarch, arch string
		machine      elf.Machine
	}{
		{"amd64", "x64", elf.EM_X86_64}, {"arm64", "arm64", elf.EM_AARCH64},
	} {
		arch, machine, err := targetArchitecture(item.goarch)
		if err != nil || arch != item.arch || machine != item.machine {
			t.Fatal(arch, machine, err)
		}
	}
	if _, _, err := targetArchitecture("386"); !errors.Is(err, ErrInvalid) {
		t.Fatal(err)
	}
}

func TestSourceRejectsUnsafeConfiguration(t *testing.T) {
	source, _, _, _ := releaseFixture(t)
	for _, base := range []string{"http://user:password@download.test/runtime/", "https://download.test/runtime/?token=secret", "file:///runtime/", "https://download.test/runtime"} {
		source.Base = base
		if err := source.Validate(); err == nil {
			t.Fatal("accepted invalid download source", base)
		}
	}
	source.Base = "https://download.test/runtime/"
	source.Keys["test"] = "-----BEGIN PRIVATE KEY-----\nsecret\n-----END PRIVATE KEY-----"
	if err := source.Validate(); err == nil {
		t.Fatal("accepted embedded private key")
	}
	if _, err := (Source{}).Latest(context.Background()); !errors.Is(err, ErrNotConfigured) {
		t.Fatal(err)
	}
}

func TestNodeReleaseEnvelope(t *testing.T) {
	path := os.Getenv("MONKEYAI_TEST_RELEASE_VECTOR")
	if path == "" {
		t.Skip("the installation harness supplies a freshly signed Node envelope")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var vector struct {
		Envelope  json.RawMessage `json:"envelope"`
		PublicKey string          `json:"publicKey"`
		SHA256    string          `json:"sha256"`
	}
	if err := json.Unmarshal(data, &vector); err != nil {
		t.Fatal(err)
	}
	source := Source{Base: "https://download.test/runtime/", Keys: map[string]string{"runtime-v1": vector.PublicKey}}
	candidate, err := source.Verify(vector.Envelope, time.Now())
	if err != nil || candidate.SHA256 != vector.SHA256 {
		t.Fatal("Node publication did not interoperate", candidate, err)
	}
}
