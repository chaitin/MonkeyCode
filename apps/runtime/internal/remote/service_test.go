// [INPUT]: 依赖可配置授权的真实中转、持久设备状态和服务生命周期。
// [OUTPUT]: 验证显式恢复的握手重试和确认后撤销；刷新保留在途开启请求，手动关闭可中断它。
// [POS]: 发布服务的生命周期回归，不依赖 Desktop 界面。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package remote

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/relayfixture"
	"github.com/google/uuid"
)

type serviceFixture struct {
	options      ServiceOptions
	relay        *relayfixture.Server
	http         *httptest.Server
	admin, token string
	stateOptions StateOptions
}

func serviceSetup(t *testing.T) *serviceFixture {
	t.Helper()
	return serviceSetupWithGrants(t, nil)
}

func serviceSetupWithGrants(t *testing.T, extra []relayfixture.Grant) *serviceFixture {
	t.Helper()
	opts := stateOptions(t)
	f := &serviceFixture{admin: strings.Repeat("a", 32), token: strings.Repeat("p", 32), stateOptions: opts}
	var err error
	grants := []relayfixture.Grant{{Token: f.token, ID: uuid.NewString(), UserID: opts.Identity.UserID, Scopes: []string{"device:bind", "device:publish", "device:manage"}}}
	for _, grant := range extra {
		if grant.UserID == "" {
			grant.UserID = opts.Identity.UserID
		}
		grants = append(grants, grant)
	}
	f.relay, err = relayfixture.New(relayfixture.Config{ServerID: opts.Identity.ServerID, AdminToken: f.admin, Grants: grants})
	if err != nil {
		t.Fatal(err)
	}
	f.http = httptest.NewTLSServer(f.relay)
	f.relay.SetPublicURL(f.http.URL)
	t.Cleanup(func() { f.relay.Close(); f.http.Close() })
	opts.ServerURL = f.http.URL
	f.stateOptions = opts
	owner := identity.New(identity.Options{ProfileDir: opts.ProfileDir, ServerURL: opts.ServerURL, UserID: opts.Identity.UserID, DataKey: opts.DataKey, Log: func(string) {}})
	if err := owner.Adopt(&identity.Credentials{Server: opts.ServerURL, UserID: opts.Identity.UserID, Tokens: &identity.TokenSet{AccessToken: f.token, RefreshToken: "unused", ExpiresAt: time.Now().Add(time.Hour).UTC().Format(time.RFC3339Nano)}}); err != nil {
		t.Fatal(err)
	}
	f.options = ServiceOptions{BindingOptions: BindingOptions{ProfileDir: opts.ProfileDir, ServerURL: opts.ServerURL, UserID: opts.Identity.UserID, MachineID: opts.Identity.MachineID, DeviceName: "test-device", DataKey: opts.DataKey, HTTPClient: f.http.Client(), AccessToken: owner.AccessToken,
		Discover: func(context.Context) (*controlplane.RuntimeMetadata, error) {
			return &controlplane.RuntimeMetadata{ServerID: opts.Identity.ServerID, BridgeURL: "wss" + strings.TrimPrefix(f.http.URL, "https") + "/api/v1/endpoint-bridge", SigningKeys: f.relay.SigningKeys(), Features: map[string]bool{"runtime_relay": true, "desktop_managed": true, "device_binding": true}}, nil
		},
	}, RetryMin: 20 * time.Millisecond, RetryMax: 50 * time.Millisecond, Revoke: func(ctx context.Context, machine string, version uint64) error {
		request, err := http.NewRequestWithContext(ctx, "DELETE", f.http.URL+"/api/v1/endpoints/"+machine, nil)
		if err != nil {
			return err
		}
		request.Header.Set("Authorization", "Bearer "+f.token)
		request.Header.Set("If-Match", `"`+strconv.FormatUint(version, 10)+`"`)
		response, err := f.http.Client().Do(request)
		if err != nil {
			return err
		}
		defer response.Body.Close()
		if response.StatusCode == 204 || response.StatusCode == 404 {
			return nil
		}
		return &controlplane.Error{Status: response.StatusCode, Message: "fixture revoke failed"}
	}}
	return f
}
func serviceWait(t *testing.T, s *Service, phase string) ServiceStatus {
	t.Helper()
	deadline := time.NewTimer(5 * time.Second)
	defer deadline.Stop()
	ticker := time.NewTicker(5 * time.Millisecond)
	defer ticker.Stop()
	for {
		status := s.Status()
		if status.Phase == phase {
			return status
		}
		select {
		case <-deadline.C:
			t.Fatalf("service stayed %s (%s), want %s", status.Phase, status.Reason, phase)
		case <-ticker.C:
		}
	}
}
func (f *serviceFixture) action(t *testing.T, value any) {
	t.Helper()
	data, _ := json.Marshal(value)
	request, _ := http.NewRequest("POST", f.http.URL+"/_test/control", bytes.NewReader(data))
	request.Header.Set("Authorization", "Bearer "+f.admin)
	response, err := f.http.Client().Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != 204 {
		body, _ := io.ReadAll(response.Body)
		t.Fatalf("control %d %s", response.StatusCode, body)
	}
}
func newServiceForTest(t *testing.T, options ServiceOptions) *Service {
	t.Helper()
	s := NewService(options)
	t.Cleanup(s.Close)
	s.Start()
	return s
}

func TestServicePublishesOnlyWhenEnabledAndReconnectsSameProcess(t *testing.T) {
	f := serviceSetup(t)
	s := newServiceForTest(t, f.options)
	disabled := serviceWait(t, s, "disabled")
	if !disabled.Supported || disabled.Device == nil || disabled.Device.Enabled {
		t.Fatal("initial service unexpectedly published")
	}
	if _, err := s.SetEnabled(context.Background(), true); err != nil {
		t.Fatal(err)
	}
	serviceWait(t, s, "online")
	s.mu.Lock()
	first := s.endpoint
	epoch := first.Ready().LeaseEpoch
	s.mu.Unlock()
	f.action(t, map[string]any{"action": "disconnect", "user_id": f.stateOptions.Identity.UserID, "machine_id": f.stateOptions.Identity.MachineID, "channel_kind": "control"})
	select {
	case <-first.Done():
	case <-time.After(time.Second):
		t.Fatal("old endpoint did not close")
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		s.mu.Lock()
		next := s.endpoint
		ready := next != nil && next != first
		s.mu.Unlock()
		if ready {
			if next.Ready().LeaseEpoch <= epoch {
				t.Fatal("reconnect reused old epoch")
			}
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("service did not reconnect", s.Status())
		}
		time.Sleep(5 * time.Millisecond)
	}
	if _, err := s.SetEnabled(context.Background(), false); err != nil {
		t.Fatal(err)
	}
	status := serviceWait(t, s, "disabled")
	if status.Device.Enabled || status.Device.PendingRevoke {
		t.Fatal("disable not persisted and synchronized")
	}
	if _, err := s.SetEnabled(context.Background(), true); err != nil {
		t.Fatal(err)
	}
	serviceWait(t, s, "online")
}

func TestOfflineDisableSurvivesRestartAndOnlyExplicitEnableRestores(t *testing.T) {
	f := serviceSetup(t)
	s := newServiceForTest(t, f.options)
	serviceWait(t, s, "disabled")
	if _, err := s.SetEnabled(context.Background(), true); err != nil {
		t.Fatal(err)
	}
	serviceWait(t, s, "online")
	f.action(t, map[string]any{"action": "authorization_unavailable"})
	status, err := s.SetEnabled(context.Background(), false)
	if err != nil {
		t.Fatal(err)
	}
	if status.Device == nil || status.Device.Enabled || !status.Device.PendingRevoke {
		t.Fatal("offline disable not saved")
	}
	s.Close()
	restarted := newServiceForTest(t, f.options)
	serviceWait(t, restarted, "revocation_pending")
	f.action(t, map[string]any{"action": "authorization_available"})
	status = serviceWait(t, restarted, "disabled")
	if status.Device.Enabled || status.Device.PendingRevoke {
		t.Fatal("restart revived disabled device")
	}
	if _, err := restarted.SetEnabled(context.Background(), true); err != nil {
		t.Fatal(err)
	}
	serviceWait(t, restarted, "online")
	if err := restarted.LoginChanged(context.Background()); err != nil {
		t.Fatal(err)
	}
	if status := serviceWait(t, restarted, "online"); !status.Device.Enabled {
		t.Fatal("new login lost explicitly enabled access")
	}
}

func TestRefreshDuringExplicitEnablePreservesRequest(t *testing.T) {
	f := serviceSetup(t)
	entered, release := make(chan struct{}), make(chan struct{})
	discover := f.options.Discover
	var hold atomic.Bool
	f.options.Discover = func(ctx context.Context) (*controlplane.RuntimeMetadata, error) {
		if hold.Swap(false) {
			close(entered)
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case <-release:
			}
		}
		return discover(ctx)
	}
	s := newServiceForTest(t, f.options)
	serviceWait(t, s, "disabled")
	hold.Store(true)
	enabled := make(chan error, 1)
	go func() { _, err := s.SetEnabled(t.Context(), true); enabled <- err }()
	select {
	case <-entered:
	case <-time.After(time.Second):
		t.Fatal("enable did not start discovery")
	}
	s.Refresh()
	close(release)
	if err := <-enabled; err != nil {
		t.Fatal("refresh discarded the user's enable request", err)
	}
	serviceWait(t, s, "online")
}

func TestDisableInterruptsAnEnableWaitingForDiscovery(t *testing.T) {
	f := serviceSetup(t)
	entered, release := make(chan struct{}), make(chan struct{})
	options := f.options
	var attempts atomic.Int32
	options.Discover = func(ctx context.Context) (*controlplane.RuntimeMetadata, error) {
		if attempts.Add(1) > 1 {
			return nil, nil
		}
		close(entered)
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-release:
			return f.options.Discover(ctx)
		}
	}
	s := NewService(options)
	t.Cleanup(s.Close)
	enabled := make(chan error, 1)
	go func() { _, err := s.SetEnabled(context.Background(), true); enabled <- err }()
	select {
	case <-entered:
	case <-time.After(time.Second):
		t.Fatal("enable did not request discovery")
	}
	if _, err := s.SetEnabled(context.Background(), false); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-enabled:
		if !errors.Is(err, context.Canceled) && !errors.Is(err, ErrStateChanged) {
			t.Fatal(err)
		}
	case <-time.After(time.Second):
		t.Fatal("disable did not cancel discovery")
	}
	if state, err := LoadStoredState(f.stateOptions); err != nil || state != nil {
		t.Fatal("cancelled enable created or enabled device state", err)
	}
}

func TestStoredStateCanBeDisabledWithoutDiscoveryOrOAuthFile(t *testing.T) {
	opts := stateOptions(t)
	state := openState(t, opts)
	if _, err := state.SetEnabled(true); err != nil {
		t.Fatal(err)
	}
	opts.Identity.ServerID = ""
	if err := os.Remove(filepath.Join(opts.ProfileDir, identity.CredentialsFile)); err != nil {
		t.Fatal(err)
	}
	loaded, err := LoadStoredState(opts)
	if err != nil || loaded == nil {
		t.Fatal(err)
	}
	if _, err := loaded.SetEnabled(false); err != nil {
		t.Fatal(err)
	}
	value := snapshot(t, state)
	if value.Enabled || !value.PendingRevoke {
		t.Fatal("offline state lost disable")
	}
}

type serviceRoundTripper func(*http.Request) (*http.Response, error)

func (f serviceRoundTripper) RoundTrip(request *http.Request) (*http.Response, error) {
	return f(request)
}

func TestExplicitRestoreRetriesBeforeControlReady(t *testing.T) {
	f := serviceSetup(t)
	var interrupt atomic.Bool
	var failures atomic.Int32
	client := *f.options.HTTPClient
	base := client.Transport
	client.Transport = serviceRoundTripper(func(request *http.Request) (*http.Response, error) {
		if request.URL.Query().Get("channel_kind") == "control" && interrupt.CompareAndSwap(true, false) {
			failures.Add(1)
			return nil, errors.New("transient handshake failure")
		}
		return base.RoundTrip(request)
	})
	f.options.HTTPClient = &client
	s := newServiceForTest(t, f.options)
	serviceWait(t, s, "disabled")
	if _, err := s.SetEnabled(context.Background(), true); err != nil {
		t.Fatal(err)
	}
	serviceWait(t, s, "online")
	if _, err := s.SetEnabled(context.Background(), false); err != nil {
		t.Fatal(err)
	}
	serviceWait(t, s, "disabled")
	interrupt.Store(true)
	if _, err := s.SetEnabled(context.Background(), true); err != nil {
		t.Fatal(err)
	}
	serviceWait(t, s, "online")
	if failures.Load() != 1 {
		t.Fatal("transient control handshake failure was not injected")
	}
}

func TestRestoreConfirmationCannotReviveARevocationDuringDataAttach(t *testing.T) {
	f := serviceSetup(t)
	var interrupt atomic.Bool
	revoked := make(chan error, 1)
	refused := make(chan struct{}, 1)
	f.options.Changed = func(status ServiceStatus) {
		if status.Reason == "device_revoked" {
			select {
			case refused <- struct{}{}:
			default:
			}
		}
	}
	client := *f.options.HTTPClient
	base := client.Transport
	client.Transport = serviceRoundTripper(func(request *http.Request) (*http.Response, error) {
		if request.URL.Query().Get("channel_kind") == "data" && interrupt.CompareAndSwap(true, false) {
			// 此时控制 ready 已落盘；模拟另一端立即撤销，随后数据附着失败。
			state, err := LoadStoredState(f.stateOptions)
			if err == nil {
				var snapshot Snapshot
				snapshot, err = state.Snapshot()
				if err == nil {
					err = f.options.Revoke(request.Context(), snapshot.Identity.MachineID, snapshot.RegistrationVersion)
				}
			}
			revoked <- err
			return nil, errors.New("data attach interrupted after revocation")
		}
		return base.RoundTrip(request)
	})
	f.options.HTTPClient = &client
	s := newServiceForTest(t, f.options)
	serviceWait(t, s, "disabled")
	interrupt.Store(true)
	if _, err := s.SetEnabled(context.Background(), true); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-revoked:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("data attach did not reach the revocation boundary")
	}
	select {
	case <-refused:
	case <-time.After(5 * time.Second):
		t.Fatal("background reconnect revived revoked access", s.Status())
	}
}
