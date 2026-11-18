// [INPUT]: 依赖原地址设备状态、新地址凭据和真实 HTTP/HTTPS 中转。
// [OUTPUT]: 验证换地址后复用设备身份。离线退出保留开关，手动关闭保存撤销，联网恢复须先确认服务端。
// [POS]: 连接地址变更的生命周期回归；复用既有开关、发现和身份核验流程。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package remote

import (
	"bytes"
	"context"
	"errors"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/google/uuid"
)

func prepareServiceAddressChange(t *testing.T, f *serviceFixture) *State {
	t.Helper()
	old := f.stateOptions
	old.ServerURL = "https://old-control.example.test:8443/legacy"
	saveAddressCredentials(t, old, f.token)
	state := openState(t, old)
	if _, err := state.SetEnabled(true); err != nil {
		t.Fatal(err)
	}
	saveAddressCredentials(t, f.stateOptions, f.token)
	return state
}

func TestServiceAddressChangeFromHTTPToHTTPSKeepsDevice(t *testing.T) {
	f := serviceSetup(t)
	previous := httptest.NewServer(f.relay)
	t.Cleanup(previous.Close)
	f.relay.SetPublicURL(previous.URL)
	oldState := f.stateOptions
	oldState.ServerURL = previous.URL
	oldOwner := saveAddressCredentials(t, oldState, f.token)
	oldOptions := f.options
	oldOptions.ServerURL, oldOptions.HTTPClient, oldOptions.AccessToken = previous.URL, previous.Client(), oldOwner.AccessToken
	oldOptions.Discover = func(ctx context.Context) (*controlplane.RuntimeMetadata, error) {
		metadata, err := f.options.Discover(ctx)
		if err == nil {
			metadata.BridgeURL = "ws" + strings.TrimPrefix(previous.URL, "http") + "/api/v1/endpoint-bridge"
			metadata.FilesOrigin = previous.URL
		}
		return metadata, err
	}
	first := newServiceForTest(t, oldOptions)
	bound := serviceWait(t, first, "disabled")
	first.Close()
	before, err := openState(t, oldState).SetEnabled(true)
	if err != nil {
		t.Fatal(err)
	}
	// 同一服务端从 HTTP 切到 HTTPS，复用原登记和公钥，只走一次既有发现流程。
	f.relay.SetPublicURL(f.http.URL)
	owner := saveAddressCredentials(t, f.stateOptions, f.token)
	options := f.options
	options.AccessToken, options.DiscoveryInterval = owner.AccessToken, time.Hour
	var discoveries atomic.Int32
	options.Discover = func(ctx context.Context) (*controlplane.RuntimeMetadata, error) {
		discoveries.Add(1)
		metadata, err := f.options.Discover(ctx)
		if err == nil {
			metadata.FilesOrigin = f.http.URL
		}
		return metadata, err
	}
	s := newServiceForTest(t, options)
	status := serviceWait(t, s, "online")
	if status.Device == nil || status.Device.PublicKey != before.PublicKey || status.Device.Identity != before.Identity || !status.Device.Enabled || status.Device.RegistrationVersion < bound.Device.RegistrationVersion {
		t.Fatalf("address change lost the original device registration: got %+v, bound %+v", status.Device, bound.Device)
	}
	if got := snapshot(t, openState(t, f.stateOptions)); got != *status.Device {
		t.Fatal("WSS connection used state that was not persisted")
	}
	if discoveries.Load() != 1 {
		t.Fatalf("address change added duplicate discovery: %d", discoveries.Load())
	}
}

func TestServiceAddressChangeHonorsAccessIntent(t *testing.T) {
	for _, action := range []string{"start", "enable", "disable", "relogin", "logout", "pending_revoke"} {
		t.Run(action, func(t *testing.T) {
			f := serviceSetup(t)
			old := prepareServiceAddressChange(t, f)
			if action == "enable" || action == "pending_revoke" {
				if _, err := old.SetEnabled(false); err != nil {
					t.Fatal(err)
				}
			}
			before := snapshot(t, old)
			s := NewService(f.options)
			t.Cleanup(s.Close)
			var err error
			switch action {
			case "start", "pending_revoke":
				s.Start()
			case "enable":
				_, err = s.SetEnabled(context.Background(), true)
			case "disable":
				_, err = s.SetEnabled(context.Background(), false)
			case "relogin":
				err = s.LoginChanged(context.Background())
			case "logout":
				s.PauseCredentials()
			}
			if err != nil {
				t.Fatal(err)
			}
			enabled := action == "start" || action == "enable" || action == "relogin" || action == "logout"
			if action == "logout" {
				serviceWait(t, s, "paused")
			} else if enabled {
				serviceWait(t, s, "online")
			} else {
				serviceWait(t, s, "disabled")
			}
			got := snapshot(t, openState(t, f.stateOptions))
			if got.Enabled != enabled || got.PendingRevoke || got.PublicKey != before.PublicKey {
				t.Fatalf("access intent was lost during address change: %+v", got)
			}
		})
	}
}

func TestServiceAddressChangeRetriesDiscoveryWithoutReplacingState(t *testing.T) {
	for _, failure := range []string{"unavailable", "missing", "invalid", "upgrade"} {
		for _, pending := range []bool{false, true} {
			name := failure + "/enabled"
			if pending {
				name = failure + "/pending_revoke"
			}
			t.Run(name, func(t *testing.T) {
				f := serviceSetup(t)
				old := prepareServiceAddressChange(t, f)
				if pending {
					if _, err := old.SetEnabled(false); err != nil {
						t.Fatal(err)
					}
				}
				before := snapshot(t, old)
				data, err := os.ReadFile(old.file)
				if err != nil {
					t.Fatal(err)
				}
				var attempts, authenticated atomic.Int32
				retried, recoverDiscovery := make(chan struct{}, 1), make(chan struct{})
				options := f.options
				options.Discover = func(ctx context.Context) (*controlplane.RuntimeMetadata, error) {
					if attempts.Add(1) == 1 {
						switch failure {
						case "missing":
							return nil, nil
						case "invalid":
							return nil, controlplane.ErrRuntimeMetadata
						case "upgrade":
							return nil, controlplane.ErrRuntimeUpgrade
						default:
							return nil, &controlplane.Error{Status: 503, Message: "discovery unavailable"}
						}
					}
					select {
					case retried <- struct{}{}:
					default:
					}
					select {
					case <-ctx.Done():
						return nil, ctx.Err()
					case <-recoverDiscovery:
						return f.options.Discover(ctx)
					}
				}
				options.AccessToken = func(ctx context.Context) (string, error) {
					authenticated.Add(1)
					return f.options.AccessToken(ctx)
				}
				options.Revoke = func(ctx context.Context, machine string, version uint64) error {
					authenticated.Add(1)
					return f.options.Revoke(ctx, machine, version)
				}
				s := newServiceForTest(t, options)
				phase := "error"
				if pending {
					phase = "revocation_pending"
				}
				serviceWait(t, s, phase)
				select {
				case <-retried:
				case <-time.After(time.Second):
					t.Fatalf("address change stopped discovery: attempts=%d status=%+v", attempts.Load(), s.Status())
				}
				current, err := os.ReadFile(old.file)
				if err != nil || !bytes.Equal(data, current) || authenticated.Load() != 0 {
					t.Fatal("unverified discovery modified state or used credentials", err)
				}
				close(recoverDiscovery)
				phase = "online"
				if pending {
					phase = "disabled"
				}
				status := serviceWait(t, s, phase)
				if status.Device == nil || status.Device.PublicKey != before.PublicKey || status.Device.Identity != before.Identity || status.Device.Enabled != before.Enabled || status.Device.PendingRevoke {
					t.Fatalf("discovery recovery lost device identity or access intent: %+v", status.Device)
				}
				if attempts.Load() != 2 {
					t.Fatalf("discovery recovery repeated verification: %d", attempts.Load())
				}
			})
		}
	}
}

func TestServiceAddressChangePersistsOfflineClose(t *testing.T) {
	for _, action := range []string{"disable", "logout"} {
		for _, credentials := range []string{"present", "missing"} {
			t.Run(action+"/"+credentials, func(t *testing.T) {
				f := serviceSetup(t)
				old := prepareServiceAddressChange(t, f)
				before := snapshot(t, old)
				file := filepath.Join(f.stateOptions.ProfileDir, identity.CredentialsFile)
				if credentials == "missing" {
					if err := os.Remove(file); err != nil {
						t.Fatal(err)
					}
				}
				options := f.options
				offline := errors.New("discovery offline")
				options.Discover = func(context.Context) (*controlplane.RuntimeMetadata, error) {
					return nil, offline
				}
				var authenticated atomic.Int32
				options.AccessToken = func(context.Context) (string, error) {
					authenticated.Add(1)
					return "", offline
				}
				options.Revoke = func(context.Context, string, uint64) error {
					authenticated.Add(1)
					return offline
				}
				s := NewService(options)
				t.Cleanup(s.Close)
				var err error
				switch action {
				case "disable":
					_, err = s.SetEnabled(context.Background(), false)
				case "logout":
					s.PauseCredentials()
				}
				if err != nil {
					t.Fatal("local close required discovery or credentials", err)
				}
				s.Close()
				want := before
				if action == "disable" {
					want.Enabled, want.PendingRevoke = false, true
					want.Generation++
				}
				if got := snapshot(t, old); got != want || authenticated.Load() != 0 {
					t.Fatalf("offline close lost intent or contacted an unverified server: %+v", got)
				}
				if action == "logout" && credentials == "present" {
					if err := os.Remove(file); err != nil {
						t.Fatal(err)
					}
				}
				// 同一账号重新登录并启动时，读取退出或手动关闭留下的开关。
				owner := saveAddressCredentials(t, f.stateOptions, f.token)
				recovered := f.options
				recovered.AccessToken = owner.AccessToken
				next := newServiceForTest(t, recovered)
				if action == "logout" {
					status := serviceWait(t, next, "online")
					if status.Device == nil || !status.Device.Enabled || status.Device.Generation != before.Generation || status.Device.PublicKey != before.PublicKey {
						t.Fatal("restart after logout lost the enabled device")
					}
					return
				}
				status := serviceWait(t, next, "disabled")
				if status.Device == nil || status.Device.Enabled || status.Device.PendingRevoke || status.Device.PublicKey != before.PublicKey {
					t.Fatalf("restart lost persisted close intent: %+v", status)
				}
				if _, err := next.SetEnabled(context.Background(), true); err != nil {
					t.Fatal(err)
				}
				serviceWait(t, next, "online")
			})
		}
	}
}

func TestServiceAddressChangeRetryStopsOnIdentityFailureOrPause(t *testing.T) {
	for _, failure := range []string{"identity", "credentials", "pause"} {
		t.Run(failure, func(t *testing.T) {
			f := serviceSetup(t)
			old := prepareServiceAddressChange(t, f)
			if _, err := old.SetEnabled(false); err != nil {
				t.Fatal(err)
			}
			before, err := os.ReadFile(old.file)
			if err != nil {
				t.Fatal(err)
			}
			var attempts, authenticated atomic.Int32
			entered, release := make(chan struct{}, 1), make(chan struct{})
			var once sync.Once
			unblock := func() { once.Do(func() { close(release) }) }
			t.Cleanup(unblock)
			options := f.options
			options.Discover = func(ctx context.Context) (*controlplane.RuntimeMetadata, error) {
				if attempts.Add(1) == 1 {
					return nil, controlplane.ErrRuntimeMetadata
				}
				select {
				case entered <- struct{}{}:
				default:
				}
				// 故意允许取消后的发现返回，验证迟到的有效文档也不能启动连接。
				<-release
				metadata, err := f.options.Discover(ctx)
				if failure == "identity" && err == nil {
					metadata.ServerID = uuid.NewString()
				}
				return metadata, err
			}
			options.AccessToken = func(context.Context) (string, error) {
				authenticated.Add(1)
				return "", ErrCredentials
			}
			options.Revoke = func(context.Context, string, uint64) error {
				authenticated.Add(1)
				return ErrCredentials
			}
			s := NewService(options)
			t.Cleanup(s.Close)
			ctx, generation, err := s.interrupt()
			if err != nil {
				t.Fatal(err)
			}
			done := make(chan struct{})
			go func() { defer close(done); s.run(ctx, generation, false) }()
			select {
			case <-entered:
			case <-time.After(time.Second):
				t.Fatal("address change did not retry discovery")
			}
			switch failure {
			case "credentials":
				if err := os.Remove(filepath.Join(f.stateOptions.ProfileDir, identity.CredentialsFile)); err != nil {
					t.Fatal(err)
				}
			case "pause":
				s.Pause()
			}
			unblock()
			select {
			case <-done:
			case <-time.After(time.Second):
				t.Fatal("address change retried after identity rejection or pause")
			}
			status := s.Status()
			if failure == "pause" && status.Phase != "paused" || failure == "identity" && status.Reason != ErrIdentity.Error() || failure == "credentials" && status.Reason != ErrCredentials.Error() {
				t.Fatalf("address change lost the terminal reason: %+v", status)
			}
			after, err := os.ReadFile(old.file)
			if err != nil || !bytes.Equal(before, after) || authenticated.Load() != 0 || attempts.Load() != 2 {
				t.Fatal("rejected address change modified state, used credentials or kept retrying", err)
			}
		})
	}
}

func TestServiceAddressChangeRequiresConfirmedServer(t *testing.T) {
	for _, action := range []string{"enable", "logout"} {
		for _, failure := range []string{"unavailable", "missing", "different", "cancelled", "credentials", "no_discovery"} {
			t.Run(action+"/"+failure, func(t *testing.T) {
				f := serviceSetup(t)
				old := prepareServiceAddressChange(t, f)
				if _, err := old.SetEnabled(false); err != nil {
					t.Fatal(err)
				}
				file := filepath.Join(f.stateOptions.ProfileDir, StateFile)
				before, err := os.ReadFile(file)
				if err != nil {
					t.Fatal(err)
				}
				options := f.options
				unavailable := errors.New("discovery temporarily unavailable")
				options.Discover = func(ctx context.Context) (*controlplane.RuntimeMetadata, error) {
					switch failure {
					case "unavailable":
						return nil, unavailable
					case "missing":
						return nil, nil
					case "cancelled", "credentials":
						return f.options.Discover(ctx)
					default:
						metadata, err := f.options.Discover(ctx)
						if err == nil {
							metadata.ServerID = uuid.NewString()
						}
						return metadata, err
					}
				}
				if failure == "no_discovery" {
					options.Discover = nil
				}
				if failure == "credentials" {
					previous := f.stateOptions
					previous.ServerURL = old.server
					saveAddressCredentials(t, previous, f.token)
				}
				options.Revoke = func(context.Context, string, uint64) error {
					t.Error("unverified server received a revocation from the old state")
					return nil
				}
				s := NewService(options)
				t.Cleanup(s.Close)
				ctx, cancel := context.WithCancel(context.Background())
				defer cancel()
				if failure == "cancelled" {
					cancel()
				}
				if action == "logout" {
					s.PauseCredentials()
					if after, readErr := os.ReadFile(file); readErr != nil || !bytes.Equal(before, after) {
						t.Fatal("logout touched the saved switch", readErr)
					}
					return
				}
				_, err = s.SetEnabled(ctx, true)
				if err == nil || failure == "unavailable" && !errors.Is(err, unavailable) {
					t.Fatalf("unconfirmed server was adopted or lost the discovery failure: %v", err)
				}
				if failure == "cancelled" && !errors.Is(err, context.Canceled) {
					t.Fatalf("cancelled discovery lost its cause: %v", err)
				}
				if (failure == "missing" || failure == "no_discovery") && (!errors.Is(err, ErrUnsupported) || s.Status().Reason != ErrUnsupported.Error()) {
					t.Fatalf("missing discovery was mistaken for an identity conflict: %v, %+v", err, s.Status())
				}
				if failure == "credentials" && !errors.Is(err, ErrCredentials) {
					t.Fatalf("mismatched credentials were accepted: %v", err)
				}
				if failure == "different" && !errors.Is(err, ErrIdentity) {
					t.Fatalf("another server identity was accepted: %v", err)
				}
				after, err := os.ReadFile(file)
				if err != nil || !bytes.Equal(before, after) {
					t.Fatal("failed discovery modified the original state", err)
				}
			})
		}
	}
}
