// [INPUT]: 依赖真实临时目录、安装锁和账号目录映射。
// [OUTPUT]: 验证重启身份稳定、秘密不输出、并发互斥及损坏时拒绝重建。
// [POS]: 独立安装的磁盘边界回归；不以伪造内存状态代替持久读写。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package installation

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/profilelock"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
)

func newInstallation(t *testing.T) *Installation {
	t.Helper()
	i, err := Acquire(filepath.Join(t.TempDir(), "runtime"), true)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(i.Close)
	return i
}

func TestInstallationPersistsIdentityAndRefusesConcurrentOwners(t *testing.T) {
	i := newInstallation(t)
	key, seed, machine, public := bytes.Clone(i.DataKey), bytes.Clone(i.ExecutionSeed), i.MachineID, i.PublicKey()
	_, err := Acquire(i.Root, false)
	var locked *profilelock.LockedError
	if !errors.As(err, &locked) {
		t.Fatalf("concurrent owner: %v", err)
	}
	read, err := Read(i.Root)
	if err != nil || read.PublicKey() != public {
		t.Fatalf("read-only status while serving: %v", err)
	}
	encoded, err := json.Marshal(read)
	if err != nil || bytes.Contains(encoded, []byte(base64.StdEncoding.EncodeToString(key))) ||
		bytes.Contains(encoded, []byte(base64.StdEncoding.EncodeToString(seed))) {
		t.Fatal("public installation serialization contains secrets")
	}
	i.Close()
	again, err := Acquire(i.Root, true)
	if err != nil {
		t.Fatal(err)
	}
	defer again.Close()
	if again.MachineID != machine || again.PublicKey() != public || !bytes.Equal(key, again.DataKey) {
		t.Fatal("restart changed installation identity")
	}
}

func TestInstallationDoesNotRegenerateLostOrCorruptSecrets(t *testing.T) {
	for _, change := range []string{"missing", "truncated", "unknown-version"} {
		t.Run(change, func(t *testing.T) {
			i := newInstallation(t)
			if err := store.WriteJSON(filepath.Join(i.Root, configFile), accountConfig{Version: 1}); err != nil {
				t.Fatal(err)
			}
			i.Close()
			path := filepath.Join(i.Root, secretsFile)
			var err error
			switch change {
			case "missing":
				err = os.Remove(path)
			case "truncated":
				err = os.WriteFile(path, []byte("{"), 0o600)
			case "unknown-version":
				err = os.WriteFile(path, []byte(`{"version":2}`), 0o600)
			}
			if err != nil {
				t.Fatal(err)
			}
			if reopened, err := Acquire(i.Root, true); err == nil {
				reopened.Close()
				t.Fatal("damaged installation was silently replaced")
			}
		})
	}
}

func TestAccountMappingSeparatesCredentialsAndPreservesOtherAccounts(t *testing.T) {
	i := newInstallation(t)
	server, user := uuid.NewString(), uuid.NewString()
	a, err := i.PrepareAccount("http://example.test", server, user, "server")
	if err != nil {
		t.Fatal(err)
	}
	if i.DataDir(a) == i.CredentialsDir(a) {
		t.Fatal("execution data shares credential directory")
	}
	if err := i.RememberAccount(a); err != nil {
		t.Fatal(err)
	}
	if _, err := i.ActiveAccount(); !errors.Is(err, ErrAccount) {
		t.Fatal("preparing an account activated it before login committed")
	}
	if err := i.SelectAccount(a); err != nil {
		t.Fatal(err)
	}
	b, err := i.PrepareAccount("https://other.test", uuid.NewString(), user, "other")
	if err != nil {
		t.Fatal(err)
	}
	if err := i.RememberAccount(b); err != nil {
		t.Fatal(err)
	}
	active, err := i.ActiveAccount()
	if err != nil || active != a {
		t.Fatal("an incomplete second login changed the active target")
	}
	if err := i.SelectAccount(b); err != nil {
		t.Fatal(err)
	}
	config, err := i.config()
	if err != nil || len(config.Accounts) != 2 {
		t.Fatal("selecting another server discarded account data")
	}
	a.DataDir = "../desktop"
	if err := i.SelectAccount(a); !errors.Is(err, ErrAccount) {
		t.Fatal("accepted execution data outside installation")
	}
	if _, err := i.PrepareAccount("http://example.test", "../../escape", user, "server"); !errors.Is(err, ErrAccount) {
		t.Fatal("accepted non-canonical account path")
	}
}

func TestReadDoesNotCreateAnInstallation(t *testing.T) {
	path := filepath.Join(t.TempDir(), "missing")
	if _, err := Read(path); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("read missing installation: %v", err)
	}
	if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("status created a new installation")
	}
}

func TestExpiredCredentialsRemainRevocableOnlyForTheirOwner(t *testing.T) {
	i := newInstallation(t)
	a, err := i.PrepareAccount("http://example.test", uuid.NewString(), uuid.NewString(), "server")
	if err != nil {
		t.Fatal(err)
	}
	write := func(user string) {
		value := identity.Credentials{Server: a.ServerURL, UserID: user, ClientID: identity.RuntimeClientID, DeviceGrant: &identity.DeviceGrant{ServerID: a.ServerID, MachineID: i.MachineID}}
		data, _ := json.Marshal(value)
		ciphertext, nonce, err := identity.Seal(i.DataKey, data)
		if err != nil {
			t.Fatal(err)
		}
		encoded, _ := json.Marshal(map[string]any{"version": 1, "ciphertext": base64.StdEncoding.EncodeToString(ciphertext), "nonce": base64.StdEncoding.EncodeToString(nonce)})
		if err := store.WriteDurable(filepath.Join(i.CredentialsDir(a), identity.CredentialsFile), encoded); err != nil {
			t.Fatal(err)
		}
	}
	write(a.UserID)
	if _, err := i.Credentials(a); !errors.Is(err, ErrAccount) {
		t.Fatal("expired credentials authorized execution", err)
	}
	if _, err := i.OwnedCredentials(a); err != nil {
		t.Fatal("expired own credentials blocked logout", err)
	}
	write(uuid.NewString())
	if _, err := i.OwnedCredentials(a); !errors.Is(err, ErrAccount) {
		t.Fatal("accepted another account's credentials", err)
	}
}
