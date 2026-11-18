// [INPUT]: 依赖真实 TLS 中转、新旧授权、持久设备状态和可控发现。
// [OUTPUT]: 验证重登、唤醒、并发关闭与补撤销。发布被拒后独立绑定，显式恢复失败后仍可再试。
// [POS]: Service 登录生命周期回归；与显式启停测试共用中转夹具，不修改正式服务端。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package remote

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/relayfixture"
	"github.com/google/uuid"
)

func TestLoginChangedPreservesEnabledWithNewGrant(t *testing.T) {
	nextToken := strings.Repeat("n", 32)
	f := serviceSetupWithGrants(t, []relayfixture.Grant{{Token: nextToken, ID: uuid.NewString(), Scopes: []string{"device:bind", "device:publish", "device:manage"}}})
	var token atomic.Value
	token.Store(f.token)
	f.options.AccessToken = func(context.Context) (string, error) { return token.Load().(string), nil }
	s, endpoint := onlineService(t, f)
	before := *s.Status().Device
	s.PauseCredentials()
	select {
	case <-endpoint.Done():
	case <-time.After(time.Second):
		t.Fatal("logout left the previous connection open")
	}
	s.Refresh()
	s.Start()
	if _, err := s.SetEnabled(t.Context(), true); !errors.Is(err, ErrCredentials) {
		t.Fatal("publish accepted during logout", err)
	}
	if s.Status().Phase != "paused" || snapshot(t, openState(t, f.stateOptions)) != before {
		t.Fatal("logout, refresh or wake changed the saved preference")
	}
	saveAddressCredentials(t, f.stateOptions, nextToken)
	token.Store(nextToken)
	if err := s.LoginChanged(t.Context()); err != nil {
		t.Fatal(err)
	}
	after := serviceWait(t, s, "online")
	if after.Device == nil || !after.Device.Enabled || after.Device.PendingRevoke || after.Device.Identity != before.Identity || after.Device.PublicKey != before.PublicKey || after.Device.Generation != before.Generation {
		t.Fatalf("relogin changed the user switch or device identity: %+v", after)
	}
	if after.Device.GrantVersion <= before.GrantVersion {
		t.Fatal("relogin did not publish with the new authorization grant")
	}
	if got := snapshot(t, openState(t, f.stateOptions)); got != *after.Device {
		t.Fatal("relogin status differs from persisted state")
	}
}

func TestLoginChangedKeepsDisabledAndPendingRevocation(t *testing.T) {
	for _, action := range []string{"disabled", "pending_revoke"} {
		t.Run(action, func(t *testing.T) {
			f := serviceSetup(t)
			bound := make(chan struct{}, 8)
			f.options.OnBound = func() { bound <- struct{}{} }
			s, _ := onlineService(t, f)
			if action == "pending_revoke" {
				f.action(t, map[string]any{"action": "authorization_unavailable"})
			}
			if _, err := s.SetEnabled(t.Context(), false); err != nil {
				t.Fatal(err)
			}
			phase := "disabled"
			if action == "pending_revoke" {
				phase = "revocation_pending"
			}
			serviceWait(t, s, phase)
			s.PauseCredentials()
			before := snapshot(t, openState(t, f.stateOptions))
			for len(bound) > 0 {
				<-bound
			}
			if err := s.LoginChanged(t.Context()); err != nil {
				t.Fatal(err)
			}
			if action == "pending_revoke" {
				serviceWait(t, s, "revocation_pending")
				if got := snapshot(t, openState(t, f.stateOptions)); got != before {
					t.Fatal("relogin discarded pending revocation")
				}
				f.action(t, map[string]any{"action": "authorization_available"})
			}
			select {
			case <-bound:
			case <-time.After(5 * time.Second):
				t.Fatal("relogin did not finish identity binding", s.Status())
			}
			got := serviceWait(t, s, "disabled").Device
			if got == nil || got.Enabled || got.PendingRevoke || got.Generation != before.Generation || got.PublicKey != before.PublicKey {
				t.Fatalf("relogin restored closed access: %+v", got)
			}
		})
	}
}

func TestLoginChangedDoesNotRestoreRevokedAccessOrBypassNewPermissions(t *testing.T) {
	for _, failure := range []string{"revoked", "permission", "binding_only", "user", "server"} {
		t.Run(failure, func(t *testing.T) {
			nextToken := strings.Repeat("n", 32)
			f := serviceSetupWithGrants(t, []relayfixture.Grant{{Token: nextToken, ID: uuid.NewString(), Scopes: []string{"device:bind"}}})
			var changed atomic.Bool
			var bindings atomic.Int32
			var loginBound atomic.Bool
			afterBind := make(chan ServiceStatus, 1)
			f.options.OnBound = func() {
				bindings.Add(1)
				loginBound.Store(changed.Load())
			}
			f.options.Changed = func(status ServiceStatus) {
				if status.Phase == "error" && loginBound.Load() {
					select {
					case afterBind <- status:
					default:
					}
				}
			}
			discover := f.options.Discover
			f.options.Discover = func(ctx context.Context) (*controlplane.RuntimeMetadata, error) {
				metadata, err := discover(ctx)
				if changed.Load() && failure == "server" && err == nil {
					metadata.ServerID = uuid.NewString()
				}
				if changed.Load() && failure == "binding_only" && err == nil {
					metadata.Features["runtime_relay"] = false
				}
				return metadata, err
			}
			f.options.AccessToken = func(context.Context) (string, error) {
				if changed.Load() && (failure == "permission" || failure == "binding_only") {
					return nextToken, nil
				}
				return f.token, nil
			}
			s, _ := onlineService(t, f)
			before := *s.Status().Device
			beforeBindings := bindings.Load()
			s.PauseCredentials()
			wantReason := "device_revoked"
			switch failure {
			case "revoked":
				if err := f.options.Revoke(t.Context(), before.Identity.MachineID, before.RegistrationVersion); err != nil {
					t.Fatal(err)
				}
			case "permission":
				saveAddressCredentials(t, f.stateOptions, nextToken)
				wantReason = "permission_denied"
			case "binding_only":
				saveAddressCredentials(t, f.stateOptions, nextToken)
				wantReason = ErrUnsupported.Error()
			case "user":
				other := f.stateOptions
				other.Identity.UserID = uuid.NewString()
				saveAddressCredentials(t, other, nextToken)
				wantReason = ErrCredentials.Error()
			case "server":
				wantReason = ErrIdentity.Error()
			}
			changed.Store(true)
			if err := s.LoginChanged(t.Context()); err != nil {
				t.Fatal(err)
			}
			status := serviceWait(t, s, "error")
			if failure == "permission" || failure == "revoked" || failure == "binding_only" {
				select {
				case status = <-afterBind:
				case <-time.After(2 * time.Second):
					t.Fatal("rejected publication prevented identity-only binding")
				}
				if bindings.Load() != beforeBindings+1 {
					t.Fatal("login bound the device more than once")
				}
			}
			if status.Reason != wantReason || status.Device == nil || !status.Device.Enabled || status.Device.PendingRevoke || status.Device.Identity != before.Identity || status.Device.PublicKey != before.PublicKey || status.Device.Generation != before.Generation {
				t.Fatalf("relogin bypassed %s or lost the saved switch: %+v", failure, status)
			}
			stored, err := LoadStoredState(f.stateOptions)
			if err != nil || snapshot(t, stored) != *status.Device {
				t.Fatal("relogin status lost the confirmed host registration", err)
			}
		})
	}
}

func TestRevokedPublicationRetriesOnlyIdentityBinding(t *testing.T) {
	f := serviceSetup(t)
	var relogging atomic.Bool
	var attempts atomic.Int32
	client := *f.options.HTTPClient
	base := client.Transport
	third, release, bound := make(chan struct{}), make(chan struct{}), make(chan struct{})
	client.Transport = serviceRoundTripper(func(request *http.Request) (*http.Response, error) {
		if relogging.Load() && request.URL.Query().Get("channel_kind") == "control" {
			switch attempts.Add(1) {
			case 2:
				return nil, errors.New("identity binding temporarily unavailable")
			case 3:
				close(third)
				select {
				case <-release:
				case <-request.Context().Done():
					return nil, request.Context().Err()
				}
			}
		}
		return base.RoundTrip(request)
	})
	f.options.HTTPClient = &client
	f.options.OnBound = func() {
		if relogging.Load() {
			close(bound)
		}
	}
	s, _ := onlineService(t, f)
	before := s.Status().Device
	s.PauseCredentials()
	if err := f.options.Revoke(t.Context(), before.Identity.MachineID, before.RegistrationVersion); err != nil {
		t.Fatal(err)
	}
	relogging.Store(true)
	if err := s.LoginChanged(t.Context()); err != nil {
		t.Fatal(err)
	}
	select {
	case <-third:
	case <-time.After(2 * time.Second):
		t.Fatal("identity binding did not retry")
	}
	status := s.Status()
	s.Refresh()
	close(release)
	if status.Phase != "error" || status.Reason != "device_revoked" || !status.RestoreRequired || !status.Retrying {
		t.Fatal("an independent binding retry hid the revocation", status)
	}
	select {
	case <-bound:
	case <-time.After(2 * time.Second):
		t.Fatal("binding did not recover")
	}
	if got := attempts.Load(); got != 3 {
		t.Fatalf("binding retry repeated the rejected publication: %d handshakes", got)
	}
}

func TestBindingOnlyServerStopsAfterInvalidToken(t *testing.T) {
	f := serviceSetup(t)
	if _, err := openState(t, f.stateOptions).SetEnabled(true); err != nil {
		t.Fatal(err)
	}
	discover := f.options.Discover
	f.options.Discover = func(ctx context.Context) (*controlplane.RuntimeMetadata, error) {
		metadata, err := discover(ctx)
		metadata.Features["runtime_relay"] = false
		return metadata, err
	}
	var attempts atomic.Int32
	f.options.HTTPClient = &http.Client{Transport: serviceRoundTripper(func(r *http.Request) (*http.Response, error) {
		attempts.Add(1)
		return &http.Response{StatusCode: http.StatusUnauthorized, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(`{"error":{"code":"invalid_token"}}`)), Request: r}, nil
	})}
	s := NewService(f.options)
	t.Cleanup(s.Close)
	ctx, generation, err := s.interrupt()
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	go func() { defer close(done); s.run(ctx, generation, false) }()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatalf("terminal invalid token retried %d times", attempts.Load())
	}
	if status := s.Status(); status.Reason != ErrUnsupported.Error() || status.Retrying || attempts.Load() != 1 {
		t.Fatal("terminal binding failure lost the remote access result", status, attempts.Load())
	}
}

func TestExplicitRestoreSurvivesDiscoveryFailure(t *testing.T) {
	f := serviceSetup(t)
	f.options.RetryMin, f.options.RetryMax = time.Minute, time.Minute
	revoked := make(chan struct{})
	confirm := sync.OnceFunc(func() { close(revoked) })
	backoff := make(chan struct{})
	retrying := sync.OnceFunc(func() { close(backoff) })
	f.options.Changed = func(status ServiceStatus) {
		if status.Reason == "device_revoked" && !status.Retrying {
			confirm()
		}
		if status.Reason == "device_binding_failed" && status.Retrying {
			retrying()
		}
	}
	discover := f.options.Discover
	var offline atomic.Bool
	f.options.Discover = func(ctx context.Context) (*controlplane.RuntimeMetadata, error) {
		if offline.Load() {
			return nil, context.DeadlineExceeded
		}
		return discover(ctx)
	}
	var failControl atomic.Bool
	client := *f.options.HTTPClient
	base := client.Transport
	client.Transport = serviceRoundTripper(func(r *http.Request) (*http.Response, error) {
		if r.URL.Query().Get("channel_kind") == "control" && failControl.Swap(false) {
			return nil, errors.New("control temporarily unavailable")
		}
		return base.RoundTrip(r)
	})
	f.options.HTTPClient = &client
	s, _ := onlineService(t, f)
	device := s.Status().Device
	s.PauseCredentials()
	if err := f.options.Revoke(t.Context(), device.Identity.MachineID, device.RegistrationVersion); err != nil {
		t.Fatal(err)
	}
	if err := s.LoginChanged(t.Context()); err != nil {
		t.Fatal(err)
	}
	select {
	case <-revoked:
	case <-time.After(2 * time.Second):
		t.Fatal("relay revocation was not confirmed", s.Status())
	}
	offline.Store(true)
	if _, err := s.SetEnabled(t.Context(), true); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatal("restore did not hit the temporary discovery failure", err)
	}
	if status := s.Status(); !status.RestoreRequired || !status.Device.Enabled || status.Reason == "device_revoked" || status.Retrying {
		t.Fatal("restore failure must retain the revocation and expose this attempt's error", status)
	}
	offline.Store(false)
	failControl.Store(true)
	if _, err := s.SetEnabled(t.Context(), true); err != nil {
		t.Fatal(err)
	}
	select {
	case <-backoff:
	case <-time.After(2 * time.Second):
		t.Fatal("the accepted restore did not schedule a handshake retry", s.Status())
	}
	s.Refresh()
	if status := serviceWait(t, s, "online"); status.RestoreRequired {
		t.Fatal("confirmed restore still requests another restore", status)
	}
}

func TestSleepAndCredentialsResumeIndependently(t *testing.T) {
	for _, wakeFirst := range []bool{false, true} {
		t.Run(map[bool]string{false: "login_first", true: "wake_first"}[wakeFirst], func(t *testing.T) {
			f := serviceSetup(t)
			s, _ := onlineService(t, f)
			s.Pause()
			s.mu.Lock()
			pausedGeneration := s.generation
			s.mu.Unlock()
			s.Refresh()
			if !s.current(pausedGeneration) {
				t.Fatal("refresh restarted a suspended device")
			}
			s.PauseCredentials()
			if wakeFirst {
				s.Start()
			} else if err := s.LoginChanged(t.Context()); err != nil {
				t.Fatal(err)
			}
			if status := s.Status(); status.Phase != "paused" || status.Device == nil || !status.Device.Enabled {
				t.Fatalf("one resume event reopened paused access: %+v", status)
			}
			if wakeFirst {
				if err := s.LoginChanged(t.Context()); err != nil {
					t.Fatal(err)
				}
			} else {
				s.Start()
			}
			serviceWait(t, s, "online")
		})
	}
}

func TestLoginBindsNewGrantToFinishPendingRevoke(t *testing.T) {
	f := serviceSetup(t)
	revoke := f.options.Revoke
	var relogging atomic.Bool
	var bindings atomic.Int32
	f.options.OnBound = func() {
		if relogging.Load() {
			bindings.Add(1)
		}
	}
	f.options.Revoke = func(ctx context.Context, machine string, version uint64) error {
		if !relogging.Load() {
			return errors.New("temporarily offline")
		}
		if bindings.Load() == 0 {
			return &controlplane.Error{Status: 403, Code: "permission_denied"}
		}
		return revoke(ctx, machine, version)
	}
	s, _ := onlineService(t, f)
	if _, err := s.SetEnabled(t.Context(), false); err != nil {
		t.Fatal(err)
	}
	s.PauseCredentials()
	relogging.Store(true)
	if err := s.LoginChanged(t.Context()); err != nil {
		t.Fatal(err)
	}
	status := serviceWait(t, s, "disabled")
	if status.Device == nil || status.Device.Enabled || status.Device.PendingRevoke || bindings.Load() != 1 {
		t.Fatal("relogin failed to confirm the pending disable with a bound grant", status)
	}
}

func TestFirstLoginShowsCheckingUntilDiscovery(t *testing.T) {
	f := serviceSetup(t)
	discover := f.options.Discover
	release := make(chan struct{})
	f.options.Discover = func(ctx context.Context) (*controlplane.RuntimeMetadata, error) {
		select {
		case <-release:
			return discover(ctx)
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	s := NewService(f.options)
	t.Cleanup(s.Close)
	if err := s.LoginChanged(t.Context()); err != nil {
		t.Fatal(err)
	}
	if status := s.Status(); status.Phase != "checking" || status.Device != nil {
		t.Fatalf("first login reported a switch before reading it: %+v", status)
	}
	close(release)
	serviceWait(t, s, "disabled")
}

func TestLoginWaitsForAnAcceptedDisable(t *testing.T) {
	f := serviceSetup(t)
	s, endpoint := onlineService(t, f)
	s.op.Lock()
	release := sync.OnceFunc(s.op.Unlock)
	defer release()
	disabled := make(chan error, 1)
	go func() { _, err := s.SetEnabled(t.Context(), false); disabled <- err }()
	select {
	case <-endpoint.Done():
	case <-time.After(time.Second):
		t.Fatal("disable did not interrupt the active endpoint")
	}
	paused := make(chan struct{})
	relogged := make(chan error, 1)
	go func() {
		s.PauseCredentials()
		close(paused)
		relogged <- s.LoginChanged(t.Context())
	}()
	select {
	case <-paused:
		t.Fatal("credential change overtook the pending preference write")
	case <-time.After(30 * time.Millisecond):
	}
	release()
	if err := <-disabled; err != nil {
		t.Fatal("lost explicit disable", err)
	}
	if err := <-relogged; err != nil {
		t.Fatal(err)
	}
	serviceWait(t, s, "disabled")
	if snapshot(t, openState(t, f.stateOptions)).Enabled {
		t.Fatal("relogin reopened a device the user just closed")
	}
}

func TestLoginChangedOfflineKeepsIntentAndExplicitDisableWins(t *testing.T) {
	for _, disable := range []bool{false, true} {
		t.Run(map[bool]string{false: "recover", true: "disable"}[disable], func(t *testing.T) {
			f := serviceSetup(t)
			var offline atomic.Bool
			discover := f.options.Discover
			f.options.Discover = func(ctx context.Context) (*controlplane.RuntimeMetadata, error) {
				if offline.Load() {
					return nil, errors.New("temporarily offline")
				}
				return discover(ctx)
			}
			s, _ := onlineService(t, f)
			before := *s.Status().Device
			offline.Store(true)
			if err := s.LoginChanged(t.Context()); err != nil {
				t.Fatal(err)
			}
			serviceWait(t, s, "error")
			if got := snapshot(t, openState(t, f.stateOptions)); got != before {
				t.Fatal("offline relogin changed persisted intent")
			}
			if disable {
				if _, err := s.SetEnabled(t.Context(), false); err != nil {
					t.Fatal(err)
				}
			}
			offline.Store(false)
			phase := "online"
			if disable {
				phase = "disabled"
			}
			got := serviceWait(t, s, phase).Device
			if got == nil || got.Enabled == disable || got.PendingRevoke || got.PublicKey != before.PublicKey {
				t.Fatalf("relogin recovery lost the latest user intent: %+v", got)
			}
		})
	}
}
