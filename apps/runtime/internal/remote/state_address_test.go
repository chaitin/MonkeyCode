// [INPUT]: 依赖既有设备密文、当前地址凭据和独立安装执行种子。
// [OUTPUT]: 验证地址变更不改写设备身份；保留当前凭据核验、离线关闭、迟到回执隔离和并发关闭。
// [POS]: 设备身份与连接地址分离的回归；旧 server_url 字段仅保留文件兼容。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package remote

import (
	"bytes"
	"crypto/ed25519"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/tunnel"
	"github.com/google/uuid"
)

func saveAddressCredentials(t *testing.T, opts StateOptions, token string) *identity.Identity {
	t.Helper()
	dir := opts.CredentialsDir
	if dir == "" {
		dir = opts.ProfileDir
	}
	credentials := &identity.Credentials{Server: opts.ServerURL, UserID: opts.Identity.UserID, ClientID: opts.ClientID,
		Tokens: &identity.TokenSet{AccessToken: token, RefreshToken: "address-refresh", ExpiresAt: time.Now().Add(time.Hour).UTC().Format(time.RFC3339Nano)}}
	if opts.ClientID == identity.RuntimeClientID {
		credentials.DeviceGrant = &identity.DeviceGrant{ServerID: opts.Identity.ServerID, MachineID: opts.Identity.MachineID, GrantID: uuid.NewString()}
	}
	owner := identity.New(identity.Options{ProfileDir: dir, ServerURL: opts.ServerURL, UserID: opts.Identity.UserID, ClientID: opts.ClientID, DataKey: opts.DataKey, Log: func(string) {}})
	if err := owner.Adopt(credentials); err != nil {
		t.Fatal(err)
	}
	return owner
}

func TestStateAddressChangePreservesIdentityWithoutRewriting(t *testing.T) {
	for _, address := range []struct{ name, from, to string }{
		{"https", "http://control.example.test:80/base/", "https://control.example.test:443/base/"},
		{"host", "https://old.example.test/base", "https://new.example.test/base"},
		{"port", "https://control.example.test:8443", "https://control.example.test:9443"},
		{"path", "https://control.example.test/old", "https://control.example.test/new"},
		{"explicit_http_login", "https://control.example.test", "http://control.example.test"},
	} {
		for _, mode := range []string{"disabled", "enabled", "revocation_pending", "standalone"} {
			t.Run(address.name+"/"+mode, func(t *testing.T) {
				opts := stateOptions(t)
				opts.ServerURL = address.from
				if mode == "standalone" {
					opts.ClientID, opts.CredentialsDir = identity.RuntimeClientID, t.TempDir()
					opts.ExecutionSeed = bytes.Repeat([]byte{9}, ed25519.SeedSize)
				}
				saveAddressCredentials(t, opts, "old-access")
				old := openState(t, opts)
				if _, err := old.transaction(func(value *storedState) error {
					value.Enabled = mode == "enabled" || mode == "standalone"
					value.PendingRevoke = mode == "revocation_pending"
					value.Generation, value.RegistrationVersion, value.GrantVersion = 7, 5, 3
					return nil
				}); err != nil {
					t.Fatal(err)
				}
				before := snapshot(t, old)
				original, err := os.ReadFile(old.file)
				if err != nil {
					t.Fatal(err)
				}
				opts.ServerURL = address.to
				offline := opts
				offline.Identity.ServerID = ""
				loaded, err := LoadStoredState(offline)
				if err != nil || loaded == nil || snapshot(t, loaded) != before {
					t.Fatal("address change blocked offline state or changed identity", err)
				}
				if _, err := OpenState(opts); !errors.Is(err, ErrCredentials) {
					t.Fatalf("new connection accepted credentials for the old address: %v", err)
				}
				saveAddressCredentials(t, opts, "new-access")
				current := openState(t, opts)
				server, err := identity.NormalizeServerURL(address.to)
				if err != nil || current.server != server || snapshot(t, current) != before {
					t.Fatal("new address changed device identity or used the old issuer", err)
				}
				after, err := os.ReadFile(old.file)
				if err != nil || !bytes.Equal(original, after) {
					t.Fatal("address change rewrote the device file", err)
				}
			})
		}
	}
}

func TestStateAddressChangeRequiresMatchingIdentityAndCredentials(t *testing.T) {
	for _, change := range []string{"server", "user", "machine", "missing_server", "credentials", "client", "key", "corrupt_seed"} {
		t.Run(change, func(t *testing.T) {
			opts := stateOptions(t)
			old := openState(t, opts)
			wantErr := ErrIdentity
			if change == "corrupt_seed" {
				wantErr = ErrState
				if _, err := old.transaction(func(value *storedState) error { value.Seed = "invalid"; return nil }); err != nil {
					t.Fatal(err)
				}
			}
			original, err := os.ReadFile(old.file)
			if err != nil {
				t.Fatal(err)
			}
			opts.ServerURL = "https://new.example.test"
			switch change {
			case "server":
				opts.Identity.ServerID = uuid.NewString()
			case "user":
				opts.Identity.UserID = uuid.NewString()
			case "machine":
				opts.Identity.MachineID = uuid.NewString()
			case "missing_server":
				opts.Identity.ServerID = ""
			case "key":
				opts.ExecutionSeed = bytes.Repeat([]byte{8}, ed25519.SeedSize)
			}
			if change == "credentials" {
				wantErr = ErrCredentials
			} else {
				saveAddressCredentials(t, opts, "new-access")
			}
			if change == "client" {
				opts.ClientID, wantErr = identity.RuntimeClientID, ErrCredentials
			}
			if _, err := OpenState(opts); !errors.Is(err, wantErr) {
				t.Fatalf("open returned %v, want %v", err, wantErr)
			}
			after, err := os.ReadFile(old.file)
			if err != nil || !bytes.Equal(original, after) {
				t.Fatal("rejected open replaced the device identity", err)
			}
		})
	}
}

func TestStateLegacyAddressDoesNotConstrainIdentity(t *testing.T) {
	opts := stateOptions(t)
	state := openState(t, opts)
	if _, err := state.transaction(func(value *storedState) error {
		value.ServerURL = "unused legacy address"
		value.Generation = tunnel.MaxSafeInteger
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	before := snapshot(t, state)
	if got := snapshot(t, openState(t, opts)); got != before {
		t.Fatal("opening a legacy file changed identity or generation")
	}
}

func TestStateAddressChangeKeepsOfflineCloseAndRejectsLateReady(t *testing.T) {
	opts := stateOptions(t)
	old := openState(t, opts)
	if _, err := old.SetEnabled(true); err != nil {
		t.Fatal(err)
	}
	attempt, err := old.transaction(nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(opts.ProfileDir, identity.CredentialsFile)); err != nil {
		t.Fatal(err)
	}
	opts.ServerURL = "https://new.example.test"
	offline := opts
	offline.Identity.ServerID = ""
	state, err := LoadStoredState(offline)
	if err != nil || state == nil {
		t.Fatal("offline state unavailable after address change", err)
	}
	disabled, err := state.SetEnabled(false)
	if err != nil || disabled.Enabled || !disabled.PendingRevoke || disabled.Generation != attempt.Generation+1 {
		t.Fatal("offline close was not saved", err)
	}
	if repeated, err := state.SetEnabled(false); err != nil || repeated != disabled {
		t.Fatal("repeat close changed the saved intent", err)
	}
	saveAddressCredentials(t, opts, "new-access")
	ready := tunnel.Ready{Bound: true, ServerID: opts.Identity.ServerID, MachineID: opts.Identity.MachineID, RegistrationVersion: 2, GrantVersion: 1}
	if err := old.acceptReady(attempt, tunnel.Hello{Intent: "bind_identity"}, ready); !errors.Is(err, ErrStateChanged) {
		t.Fatalf("late ready overwrote offline close: %v", err)
	}
	if got := snapshot(t, openState(t, opts)); got != disabled {
		t.Fatal("new login changed the saved close intent")
	}
}

func TestStateAddressChangeDoesNotLoseConcurrentClose(t *testing.T) {
	opts := stateOptions(t)
	state := openState(t, opts)
	before, err := state.SetEnabled(true)
	if err != nil {
		t.Fatal(err)
	}
	opts.ServerURL = "https://new.example.test"
	saveAddressCredentials(t, opts, "new-access")
	const count = 8
	start, results := make(chan struct{}), make(chan error, count)
	for i := range count {
		go func() {
			<-start
			var err error
			if i%2 == 0 {
				_, err = OpenState(opts)
			} else {
				_, err = state.SetEnabled(false)
			}
			results <- err
		}()
	}
	close(start)
	for range count {
		if err := <-results; err != nil {
			t.Error(err)
		}
	}
	before.Enabled, before.PendingRevoke = false, true
	before.Generation++
	if got := snapshot(t, openState(t, opts)); got != before {
		t.Fatalf("concurrent open lost close intent or changed identity: %+v", got)
	}
}
