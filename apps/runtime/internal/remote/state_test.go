// [INPUT]: 依赖真实 profile 凭据、数据密钥和设备状态文件。
// [OUTPUT]: 验证身份隔离、只绑定的零执行授权版本与回退拒绝、平台能力、并发创建及落盘失败。
// [POS]: 设备执行身份的持久化回归，不依赖中转可用性。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package remote

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/tunnel"
	"github.com/coder/websocket"
	"github.com/google/uuid"
)

func stateOptions(t *testing.T) StateOptions {
	t.Helper()
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		t.Fatal(err)
	}
	opts := StateOptions{ProfileDir: t.TempDir(), ServerURL: "https://control.example.test", Identity: device.Identity{ServerID: uuid.NewString(), UserID: uuid.NewString(), MachineID: uuid.NewString()}, DataKey: key}
	owner := identity.New(identity.Options{ProfileDir: opts.ProfileDir, ServerURL: opts.ServerURL, UserID: opts.Identity.UserID, DataKey: key, Log: func(string) {}})
	if err := owner.Adopt(&identity.Credentials{Server: opts.ServerURL, UserID: opts.Identity.UserID, Tokens: &identity.TokenSet{AccessToken: "test-access", RefreshToken: "test-refresh", ExpiresAt: time.Now().Add(time.Hour).UTC().Format(time.RFC3339Nano)}}); err != nil {
		t.Fatal(err)
	}
	return opts
}

func openState(t *testing.T, opts StateOptions) *State {
	t.Helper()
	state, err := OpenState(opts)
	if err != nil {
		t.Fatal(err)
	}
	return state
}

func snapshot(t *testing.T, state *State) Snapshot {
	t.Helper()
	value, err := state.Snapshot()
	if err != nil {
		t.Fatal(err)
	}
	return value
}

func TestStateDialDeclaresLocalProtocolsAndCanonicalPlatform(t *testing.T) {
	for platform, expected := range map[string]string{"darwin": "macos", "windows": "windows", "linux": "linux"} {
		for _, intent := range []string{"bind_identity", "publish", "attach"} {
			t.Run(platform+"/"+intent, func(t *testing.T) {
				opts := stateOptions(t)
				state := openState(t, opts)
				if _, err := state.SetEnabled(true); err != nil {
					t.Fatal(err)
				}
				incoming := make(chan tunnel.Hello, 1)
				server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					ws, err := websocket.Accept(w, r, nil)
					if err != nil {
						t.Error(err)
						return
					}
					defer ws.CloseNow()
					var hello tunnel.Hello
					if err := tunnel.Read(r.Context(), ws, &hello); err != nil {
						t.Error("hello decode failed", err)
						return
					}
					incoming <- hello
					_ = tunnel.Write(r.Context(), ws, tunnel.Failure{Type: "error", Code: "permission_denied"})
				}))
				defer server.Close()
				hello := tunnel.Hello{Type: "hello", Version: tunnel.Version, Channel: "control", Intent: intent, BootID: uuid.NewString(), DisplayName: "设备", Platform: platform, Arch: "arm64", DeploymentMode: "desktop_managed", Protocols: tunnel.ProtocolVersions{ACP: []uint64{99}, RuntimeAPI: []uint64{99}}}
				if intent == "attach" {
					hello.Channel, hello.LeaseEpoch = "data", 1
				}
				ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
				defer cancel()
				_, err := state.Dial(ctx, ConnectionOptions{BridgeURL: "wss" + server.URL[len("https"):], Token: "test-oauth", Hello: hello, HTTPClient: server.Client()})
				var failure *tunnel.Failure
				if !errors.As(err, &failure) || failure.Code != "permission_denied" {
					t.Fatal("dial did not reach the peer", err)
				}
				got := <-incoming
				if got.Validate() != nil || got.Platform != expected || got.Intent != intent || got.Channel != hello.Channel || got.MachineID != opts.Identity.MachineID {
					t.Fatalf("incorrect wire identity: %+v", got)
				}
				if !slices.Equal(got.Protocols.ACP, []uint64{1}) || !slices.Equal(got.Protocols.RuntimeAPI, []uint64{1}) {
					t.Fatalf("caller changed actual protocol support: %+v", got.Protocols)
				}
				if hello.Platform != platform || hello.Protocols.ACP[0] != 99 {
					t.Fatal("dial mutated caller options")
				}
			})
		}
	}
}

func TestStateKeySurvivesConcurrentOpenAndRemainsEncrypted(t *testing.T) {
	opts := stateOptions(t)
	const count = 12
	states := make(chan Snapshot, count)
	errors := make(chan error, count)
	var done sync.WaitGroup
	for range count {
		done.Add(1)
		go func() {
			defer done.Done()
			state, err := OpenState(opts)
			if err != nil {
				errors <- err
				return
			}
			value, err := state.Snapshot()
			if err != nil {
				errors <- err
				return
			}
			states <- value
		}()
	}
	done.Wait()
	close(states)
	close(errors)
	for err := range errors {
		t.Fatal(err)
	}
	first := snapshot(t, openState(t, opts))
	for value := range states {
		if value != first {
			t.Fatal("concurrent open changed device identity")
		}
	}
	if first.Enabled || first.PendingRevoke || first.Generation != 1 || first.PublicKey == "" {
		t.Fatal("unsafe initial state")
	}
	state := openState(t, opts)
	stored, err := state.transaction(nil)
	if err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(state.file)
	if err != nil {
		t.Fatal(err)
	}
	for _, secret := range []string{stored.Seed, opts.ServerURL, opts.Identity.UserID, base64.StdEncoding.EncodeToString(opts.DataKey), "test-access", "test-refresh"} {
		if bytes.Contains(data, []byte(secret)) {
			t.Fatal("state file contains plaintext identity or secret")
		}
	}
	public, _ := json.Marshal(first)
	if bytes.Contains(public, []byte(stored.Seed)) {
		t.Fatal("snapshot leaked seed")
	}
	info, err := os.Stat(state.file)
	if err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm() != 0600 {
		t.Fatal("state file permissions")
	}
}

func TestStateRejectsOtherIdentityAndCorruptFilesWithoutReplacingThem(t *testing.T) {
	opts := stateOptions(t)
	state := openState(t, opts)
	original, err := os.ReadFile(state.file)
	if err != nil {
		t.Fatal(err)
	}
	for _, change := range []func(*StateOptions){
		func(v *StateOptions) { v.Identity.ServerID = uuid.NewString() },
		func(v *StateOptions) { v.Identity.MachineID = uuid.NewString() },
		func(v *StateOptions) { v.Identity.UserID = uuid.NewString() },
		func(v *StateOptions) { v.ServerURL = "https://different.example.test" },
		func(v *StateOptions) { v.DataKey = bytes.Repeat([]byte{7}, 32) },
	} {
		other := opts
		change(&other)
		if _, err := OpenState(other); err == nil {
			t.Fatal("adopted another identity")
		}
		current, _ := os.ReadFile(state.file)
		if !bytes.Equal(current, original) {
			t.Fatal("failed open replaced device key")
		}
	}
	for _, broken := range [][]byte{[]byte("null"), []byte(`{"version":2}`), bytes.Repeat([]byte("x"), stateLimit+1)} {
		if err := os.WriteFile(state.file, broken, 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := OpenState(opts); !errors.Is(err, ErrState) {
			t.Fatalf("corrupt state: %v", err)
		}
		current, _ := os.ReadFile(state.file)
		if !bytes.Equal(current, broken) {
			t.Fatal("corrupt identity silently regenerated")
		}
	}
}

func TestDisableSurvivesRestartAndRejectsLateReady(t *testing.T) {
	opts := stateOptions(t)
	state := openState(t, opts)
	enabled, err := state.SetEnabled(true)
	if err != nil {
		t.Fatal(err)
	}
	attempt, err := state.transaction(nil)
	if err != nil {
		t.Fatal(err)
	}
	disabled, err := state.SetEnabled(false)
	if err != nil {
		t.Fatal(err)
	}
	ready := tunnel.Ready{Type: "ready", ServerID: opts.Identity.ServerID, MachineID: opts.Identity.MachineID, Bound: true, RegistrationVersion: 2, GrantVersion: 1}
	if err := state.acceptReady(attempt, tunnel.Hello{Intent: "publish"}, ready); !errors.Is(err, ErrStateChanged) {
		t.Fatalf("late ready accepted: %v", err)
	}
	state = openState(t, opts)
	got := snapshot(t, state)
	if got.Enabled || !got.PendingRevoke || got.Generation != disabled.Generation || got.PublicKey != enabled.PublicKey {
		t.Fatal("restart forgot disable or changed key")
	}
	if _, err := state.SetEnabled(true); !errors.Is(err, ErrRevokePending) {
		t.Fatal("enabled before pending revoke confirmed")
	}
	// 新登录只绑定身份，不能恢复远程开关或丢掉待同步撤销。
	current, _ := state.transaction(nil)
	if err := state.acceptReady(current, tunnel.Hello{Intent: "bind_identity"}, ready); err != nil {
		t.Fatal(err)
	}
	got = snapshot(t, state)
	if got.Enabled || !got.PendingRevoke || got.RegistrationVersion != 2 {
		t.Fatal("binding restored access")
	}
	if err := state.ConfirmRevoked(enabled.Generation); !errors.Is(err, ErrStateChanged) {
		t.Fatal("old revoke acknowledgement was accepted")
	}
	if err := state.ConfirmRevoked(disabled.Generation); err != nil {
		t.Fatal(err)
	}
	if _, err := state.SetEnabled(true); err != nil {
		t.Fatal(err)
	}
	if snapshot(t, openState(t, opts)).PublicKey != enabled.PublicKey {
		t.Fatal("re-enable rotated key")
	}
}

func TestStateBindingAllowsZeroGrantWithoutVersionRollback(t *testing.T) {
	opts := stateOptions(t)
	state := openState(t, opts)
	attempt, _ := state.transaction(nil)
	ready := tunnel.Ready{Type: "ready", Bound: true, ServerID: opts.Identity.ServerID, MachineID: opts.Identity.MachineID, RegistrationVersion: 1}
	if err := state.acceptReady(attempt, tunnel.Hello{Intent: "bind_identity"}, ready); err != nil {
		t.Fatal("first identity binding rejected", err)
	}
	state = openState(t, opts)
	bound := snapshot(t, state)
	if bound.RegistrationVersion != 1 || bound.GrantVersion != 0 || bound.Enabled {
		t.Fatal("binding did not persist independently of execution authorization")
	}
	if _, err := state.SetEnabled(true); err != nil {
		t.Fatal(err)
	}
	attempt, _ = state.transaction(nil)
	for _, intent := range []string{"publish", "attach"} {
		if err := state.acceptReady(attempt, tunnel.Hello{Intent: intent}, ready); !errors.Is(err, ErrStateChanged) {
			t.Fatal("execution accepted a zero grant version", intent, err)
		}
	}
	ready.GrantVersion = 1
	if err := state.acceptReady(attempt, tunnel.Hello{Intent: "publish"}, ready); err != nil {
		t.Fatal(err)
	}
	attempt, _ = state.transaction(nil)
	ready.GrantVersion = 0
	if err := state.acceptReady(attempt, tunnel.Hello{Intent: "bind_identity"}, ready); !errors.Is(err, ErrStateChanged) {
		t.Fatal("identity binding rolled back an existing grant version", err)
	}
	if snapshot(t, openState(t, opts)).GrantVersion != 1 {
		t.Fatal("rejected binding changed persisted authorization")
	}
}

func TestStateDoesNotConfirmChangesThatFailToPersist(t *testing.T) {
	state := openState(t, stateOptions(t))
	writable := state.write
	failed := errors.New("disk full")
	state.write = func(string, []byte) error { return failed }
	if _, err := state.SetEnabled(true); !errors.Is(err, failed) {
		t.Fatalf("write failure lost: %v", err)
	}
	if snapshot(t, state).Enabled {
		t.Fatal("failed enable became active")
	}
	state.write = writable
	if _, err := state.SetEnabled(true); err != nil {
		t.Fatal(err)
	}
	attempt, _ := state.transaction(nil)
	state.write = func(string, []byte) error { return failed }
	ready := tunnel.Ready{Type: "ready", ServerID: state.id.ServerID, MachineID: state.id.MachineID, Bound: true, RegistrationVersion: 1, GrantVersion: 1}
	if err := state.acceptReady(attempt, tunnel.Hello{Intent: "publish"}, ready); !errors.Is(err, failed) {
		t.Fatalf("ready ignored persistence error: %v", err)
	}
	if snapshot(t, state).RegistrationVersion != 0 {
		t.Fatal("unsaved registration adopted")
	}
}

func TestNewStateRequiresCredentialsBoundToThisProfile(t *testing.T) {
	opts := stateOptions(t)
	if err := os.Remove(filepath.Join(opts.ProfileDir, identity.CredentialsFile)); err != nil {
		t.Fatal(err)
	}
	if _, err := OpenState(opts); !errors.Is(err, ErrCredentials) {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(opts.ProfileDir, StateFile)); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("unverified profile acquired a key")
	}
}
