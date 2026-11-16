// [INPUT]: 依赖真实设备密文、账号凭据、文件系统故障和服务日志回调。
// [OUTPUT]: 验证状态故障定位、日志脱敏、原始 I/O 错误保留，以及重登不覆盖设备密钥。
// [POS]: 设备状态诊断的回归边界；复用状态夹具，不连接真实账号。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package remote

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
)

func TestStateDiagnosticsIdentifyUnreadableDataWithoutLeakingOrReplacingIt(t *testing.T) {
	const secret = "private-content-must-not-appear-in-diagnostics"
	for _, test := range []struct {
		name, stage string
		change      func(*sealedState, *storedState) []byte
	}{
		{"truncated file", "decode_envelope", func(*sealedState, *storedState) []byte { return []byte(`{"version":`) }},
		{"unknown envelope field", "decode_envelope", func(*sealedState, *storedState) []byte { return []byte(`{"` + secret + `":true}`) }},
		{"large file", "size", func(*sealedState, *storedState) []byte { return bytes.Repeat([]byte("x"), stateLimit+1) }},
		{"envelope version", "envelope_version", func(s *sealedState, _ *storedState) []byte { s.Version = 2; return nil }},
		{"payload version", "payload_version", func(_ *sealedState, v *storedState) []byte { v.Version = 2; return nil }},
		{"nonce encoding", "decode_nonce", func(s *sealedState, _ *storedState) []byte { s.Nonce = "!" + secret; return nil }},
		{"ciphertext encoding", "decode_ciphertext", func(s *sealedState, _ *storedState) []byte { s.Ciphertext = "!" + secret; return nil }},
		{"authentication failure", "decrypt", func(s *sealedState, _ *storedState) []byte {
			data, _ := base64.StdEncoding.DecodeString(s.Ciphertext)
			data[0] ^= 1
			s.Ciphertext = base64.StdEncoding.EncodeToString(data)
			return nil
		}},
		{"invalid seed", "seed", func(_ *sealedState, v *storedState) []byte { v.Seed = secret; return nil }},
		{"invalid generation", "state_values", func(_ *sealedState, v *storedState) []byte { v.Generation = 0; return nil }},
		{"conflicting access flags", "state_values", func(_ *sealedState, v *storedState) []byte { v.Enabled, v.PendingRevoke = true, true; return nil }},
	} {
		t.Run(test.name, func(t *testing.T) {
			opts := stateOptions(t)
			state := openState(t, opts)
			value, err := state.read()
			if err != nil {
				t.Fatal(err)
			}
			original := value
			data, err := os.ReadFile(state.file)
			if err != nil {
				t.Fatal(err)
			}
			var sealed sealedState
			if err := json.Unmarshal(data, &sealed); err != nil {
				t.Fatal(err)
			}
			broken := test.change(&sealed, &value)
			if value != original {
				plain, err := json.Marshal(value)
				if err != nil {
					t.Fatal(err)
				}
				ciphertext, nonce, err := identity.Seal(opts.DataKey, plain)
				if err != nil {
					t.Fatal(err)
				}
				sealed.Ciphertext, sealed.Nonce = base64.StdEncoding.EncodeToString(ciphertext), base64.StdEncoding.EncodeToString(nonce)
			}
			if broken == nil {
				broken, err = json.Marshal(sealed)
				if err != nil {
					t.Fatal(err)
				}
			}
			if err := os.WriteFile(state.file, broken, 0600); err != nil {
				t.Fatal(err)
			}
			for _, open := range []func(StateOptions) (*State, error){OpenState, LoadStoredState} {
				_, err := open(opts)
				if !errors.Is(err, ErrState) || !strings.Contains(err.Error(), "stage="+test.stage) {
					t.Fatalf("missing failure stage %q: %v", test.stage, err)
				}
				if bindingReason(err) != ErrState.Error() || !terminalServiceError(err) {
					t.Fatalf("invalid state changed public reason or retry policy: %v", err)
				}
				for _, private := range []string{secret, original.Seed, opts.Identity.UserID, base64.StdEncoding.EncodeToString(opts.DataKey)} {
					if strings.Contains(err.Error(), private) {
						t.Fatal("state diagnostic leaked private data")
					}
				}
			}
			current, err := os.ReadFile(state.file)
			if err != nil || !bytes.Equal(current, broken) {
				t.Fatal("diagnosis replaced the existing device identity", err)
			}
		})
	}
}

func TestStateDiagnosisDistinguishesReloginWithAnotherDataKey(t *testing.T) {
	opts := stateOptions(t)
	state := openState(t, opts)
	original, err := os.ReadFile(state.file)
	if err != nil {
		t.Fatal(err)
	}
	// 新凭据可解密不代表原设备密文也使用这把数据密钥。
	opts.DataKey = bytes.Repeat([]byte{7}, 32)
	owner := identity.New(identity.Options{ProfileDir: opts.ProfileDir, ServerURL: opts.ServerURL, UserID: opts.Identity.UserID, DataKey: opts.DataKey, Log: func(string) {}})
	if err := owner.Adopt(&identity.Credentials{Server: opts.ServerURL, UserID: opts.Identity.UserID, Tokens: &identity.TokenSet{AccessToken: "new-access", RefreshToken: "new-refresh", ExpiresAt: time.Now().Add(time.Hour).UTC().Format(time.RFC3339Nano)}}); err != nil {
		t.Fatal(err)
	}
	_, err = OpenState(opts)
	if !errors.Is(err, ErrState) || !strings.Contains(err.Error(), "stage=decrypt") {
		t.Fatalf("device decryption failure became a sign-in or write failure: %v", err)
	}
	current, err := os.ReadFile(state.file)
	if err != nil || !bytes.Equal(current, original) {
		t.Fatal("relogin with a different data key replaced the original device", err)
	}
}

func TestStateIODiagnosticsPreserveCauseAndRetry(t *testing.T) {
	state := openState(t, stateOptions(t))
	failed := &os.PathError{Op: "rename", Path: state.file, Err: os.ErrPermission}
	state.write = func(string, []byte) error { return failed }
	_, err := state.SetEnabled(true)
	var pathErr *os.PathError
	if !errors.Is(err, os.ErrPermission) || !errors.As(err, &pathErr) || pathErr != failed {
		t.Fatalf("original write failure lost: %v", err)
	}
	if serviceReason(err) != ErrState.Error() || terminalServiceError(err) || !strings.Contains(err.Error(), "stage=write") {
		t.Fatalf("write failure lost storage classification or retry: %v", err)
	}
	if snapshot(t, state).Enabled {
		t.Fatal("failed write enabled remote access")
	}
	if err := os.Remove(state.file); err != nil {
		t.Fatal(err)
	}
	_, err = state.Snapshot()
	if !errors.Is(err, os.ErrNotExist) || serviceReason(err) != ErrState.Error() || terminalServiceError(err) || !strings.Contains(err.Error(), "stage=read_file") {
		t.Fatalf("read failure lost its cause or classification: %v", err)
	}
}

func TestStateFailureIsLoggedOnStartupAndReloginWithoutReplacingIdentity(t *testing.T) {
	opts := stateOptions(t)
	state := openState(t, opts)
	broken := []byte(`{"version":`)
	if err := os.WriteFile(state.file, broken, 0600); err != nil {
		t.Fatal(err)
	}
	logs := make(chan string, 4)
	s := newServiceForTest(t, ServiceOptions{BindingOptions: BindingOptions{
		ProfileDir: opts.ProfileDir, ServerURL: opts.ServerURL, UserID: opts.Identity.UserID, MachineID: opts.Identity.MachineID, DataKey: opts.DataKey,
		Log: func(line string) { logs <- line },
		Discover: func(context.Context) (*controlplane.RuntimeMetadata, error) {
			t.Error("unreadable local state reached discovery")
			return nil, nil
		},
		AccessToken: func(context.Context) (string, error) {
			t.Error("unreadable local state requested OAuth")
			return "", nil
		},
	}})
	status := serviceWait(t, s, "error")
	if status.Reason != ErrState.Error() || status.Device != nil {
		t.Fatalf("unreadable identity exposed a device: %+v", status)
	}
	assertLog := func() {
		t.Helper()
		select {
		case line := <-logs:
			if !strings.Contains(line, "stage=decode_envelope") || !strings.Contains(line, StateFile) {
				t.Fatalf("missing actionable storage diagnostic: %s", line)
			}
		case <-time.After(time.Second):
			t.Fatal("state failure was not logged")
		}
	}
	assertLog()
	owner := identity.New(identity.Options{ProfileDir: opts.ProfileDir, ServerURL: opts.ServerURL, UserID: opts.Identity.UserID, DataKey: opts.DataKey, Log: func(string) {}})
	if err := owner.Adopt(&identity.Credentials{Server: opts.ServerURL, UserID: opts.Identity.UserID, Tokens: &identity.TokenSet{AccessToken: "new-access", RefreshToken: "new-refresh", ExpiresAt: time.Now().Add(time.Hour).UTC().Format(time.RFC3339Nano)}}); err != nil {
		t.Fatal(err)
	}
	if err := s.LoginChanged(context.Background()); !errors.Is(err, ErrState) {
		t.Fatalf("relogin hid unreadable state: %v", err)
	}
	assertLog()
	if _, err := s.SetEnabled(context.Background(), true); !errors.Is(err, ErrState) {
		t.Fatalf("enable hid unreadable state: %v", err)
	}
	assertLog()
	current, err := os.ReadFile(filepath.Join(opts.ProfileDir, StateFile))
	if err != nil || !bytes.Equal(current, broken) {
		t.Fatal("relogin replaced the device identity", err)
	}
}

func TestBindingLogsStateFailureStageWithoutFileContent(t *testing.T) {
	opts := stateOptions(t)
	const secret = "private-field-must-not-be-logged"
	if err := os.WriteFile(filepath.Join(opts.ProfileDir, StateFile), []byte(`{"`+secret+`":true}`), 0600); err != nil {
		t.Fatal(err)
	}
	logs := make(chan string, 1)
	binding := NewBinding(BindingOptions{
		ProfileDir: opts.ProfileDir, ServerURL: opts.ServerURL, UserID: opts.Identity.UserID, MachineID: opts.Identity.MachineID, DataKey: opts.DataKey,
		Log:         func(line string) { logs <- line },
		AccessToken: func(context.Context) (string, error) { return "test-access", nil },
		Discover: func(context.Context) (*controlplane.RuntimeMetadata, error) {
			return &controlplane.RuntimeMetadata{ServerID: opts.Identity.ServerID, Features: map[string]bool{"device_binding": true}}, nil
		},
	})
	t.Cleanup(binding.Close)
	binding.Refresh()
	status := waitBinding(t, binding, "error")
	if status.Reason != ErrState.Error() {
		t.Fatalf("wrong public reason: %+v", status)
	}
	select {
	case line := <-logs:
		if !strings.Contains(line, "stage=decode_envelope") || strings.Contains(line, secret) {
			t.Fatalf("missing or unsafe state diagnostic: %s", line)
		}
	case <-time.After(time.Second):
		t.Fatal("binding did not log the storage failure")
	}
}
