// [INPUT]: 依赖独立凭据目录、设备授权回执和真实加密状态文件。
// [OUTPUT]: 验证预授权公钥保持、Desktop 凭据隔离和安装密钥不匹配时拒绝启动。
// [POS]: 独立授权到隧道证明的身份边界回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package remote

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/google/uuid"
)

func TestStandaloneStateRequiresMatchingCredentialAuthorityAndKey(t *testing.T) {
	_, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	options := StateOptions{ProfileDir: t.TempDir(), CredentialsDir: t.TempDir(), ClientID: identity.RuntimeClientID,
		ServerURL: "https://example.test", Identity: device.Identity{ServerID: uuid.NewString(), UserID: uuid.NewString(), MachineID: uuid.NewString()},
		DataKey: make([]byte, 32), ExecutionSeed: private.Seed()}
	owner := identity.New(identity.Options{ProfileDir: options.CredentialsDir, ClientID: identity.RuntimeClientID,
		ServerURL: options.ServerURL, UserID: options.Identity.UserID, DataKey: options.DataKey})
	if err := owner.Adopt(&identity.Credentials{Server: options.ServerURL, UserID: options.Identity.UserID, ClientID: identity.RuntimeClientID,
		DeviceGrant: &identity.DeviceGrant{ServerID: options.Identity.ServerID, MachineID: options.Identity.MachineID, GrantID: uuid.NewString()},
		Tokens:      &identity.TokenSet{AccessToken: "access", RefreshToken: "refresh", ExpiresAt: time.Now().Add(time.Hour).UTC().Format(time.RFC3339Nano)}}); err != nil {
		t.Fatal(err)
	}
	state, err := OpenState(options)
	if err != nil {
		t.Fatal(err)
	}
	snapshot, err := state.Snapshot()
	if err != nil || snapshot.PublicKey != base64.RawURLEncoding.EncodeToString(private.Public().(ed25519.PublicKey)) {
		t.Fatal("authorization key was replaced by a newly generated publish key")
	}
	for _, change := range []string{"client", "key", "machine", "server", "directory"} {
		t.Run(change, func(t *testing.T) {
			bad := options
			switch change {
			case "client":
				bad.ClientID = identity.ClientID
			case "key":
				bad.ExecutionSeed = make([]byte, ed25519.SeedSize)
			case "machine":
				bad.Identity.MachineID = uuid.NewString()
			case "server":
				bad.Identity.ServerID = uuid.NewString()
			case "directory":
				bad.CredentialsDir = filepath.Join(t.TempDir(), "missing")
			}
			if _, err := OpenState(bad); !errors.Is(err, ErrCredentials) && !errors.Is(err, ErrIdentity) {
				t.Fatalf("accepted changed %s: %v", change, err)
			}
		})
	}
}
