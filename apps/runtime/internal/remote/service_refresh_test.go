// [INPUT]: 依赖真实中转、设备持久状态、可控发现响应和发布服务生命周期。
// [OUTPUT]: 验证发现异常关闭访问后自动恢复、刷新合并、撤销边界及暂停后的迟到响应隔离。
// [POS]: 在线发现的故障回归；未知能力不重连，已撤销访问不因配置更新恢复。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package remote

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/google/uuid"
)

func onlineService(t *testing.T, f *serviceFixture) (*Service, *Endpoint) {
	t.Helper()
	s := newServiceForTest(t, f.options)
	serviceWait(t, s, "disabled")
	if _, err := s.SetEnabled(t.Context(), true); err != nil {
		t.Fatal(err)
	}
	serviceWait(t, s, "online")
	s.mu.Lock()
	endpoint := s.endpoint
	s.mu.Unlock()
	return s, endpoint
}

func TestServiceRefreshPreservesConnectionForTransientDiscoveryAndUnknownFeatures(t *testing.T) {
	for _, mode := range []string{"unchanged", "unknown-feature", "network", "server-error"} {
		t.Run(mode, func(t *testing.T) {
			f := serviceSetup(t)
			discover := f.options.Discover
			f.options.DiscoveryInterval = time.Hour
			var refreshing atomic.Bool
			called := make(chan struct{}, 1)
			f.options.Discover = func(ctx context.Context) (*controlplane.RuntimeMetadata, error) {
				metadata, err := discover(ctx)
				if !refreshing.Load() {
					return metadata, err
				}
				select {
				case called <- struct{}{}:
				case <-ctx.Done():
				}
				switch mode {
				case "unknown-feature":
					metadata.Features["future_feature"] = true
				case "network":
					return nil, errors.New("temporary discovery network failure")
				case "server-error":
					return nil, &controlplane.Error{Status: 503, Message: "temporarily unavailable"}
				}
				return metadata, err
			}
			s, first := onlineService(t, f)
			refreshing.Store(true)
			// 下一次发现开始，证明前一次结果已处理；不靠睡眠猜测后台进度。
			for range 2 {
				s.Refresh()
				select {
				case <-called:
				case <-time.After(time.Second):
					t.Fatal("online refresh was not consumed")
				}
			}
			select {
			case <-first.Done():
				t.Fatal("benign discovery result interrupted active connections")
			default:
			}
			if status := s.Status(); status.Phase != "online" || status.Reason != "" {
				t.Fatal("benign discovery result changed online status", status)
			}
		})
	}
}

func TestServiceRefreshClosesUntrustedAccessAndRecoversDiscovery(t *testing.T) {
	for _, mode := range []string{"missing", "relay-disabled", "managed-disabled", "server-changed", "invalid", "upgrade"} {
		t.Run(mode, func(t *testing.T) {
			f := serviceSetup(t)
			discover := f.options.Discover
			f.options.DiscoveryInterval = time.Hour
			var refreshing atomic.Bool
			var calls atomic.Int32
			var tokenCalls atomic.Int32
			accessToken := f.options.AccessToken
			f.options.AccessToken = func(ctx context.Context) (string, error) {
				tokenCalls.Add(1)
				return accessToken(ctx)
			}
			f.options.Discover = func(ctx context.Context) (*controlplane.RuntimeMetadata, error) {
				metadata, err := discover(ctx)
				if !refreshing.Load() {
					return metadata, err
				}
				calls.Add(1)
				switch mode {
				case "missing":
					return nil, nil
				case "relay-disabled":
					metadata.Features["runtime_relay"] = false
				case "managed-disabled":
					metadata.Features["desktop_managed"] = false
				case "server-changed":
					metadata.ServerID = uuid.NewString()
				case "invalid":
					return nil, controlplane.ErrRuntimeMetadata
				case "upgrade":
					return nil, controlplane.ErrRuntimeUpgrade
				}
				return metadata, err
			}
			s, first := onlineService(t, f)
			initial := s.Status()
			beforeTokens := tokenCalls.Load()
			refreshing.Store(true)
			s.Refresh()
			status := serviceWait(t, s, "error")
			want := ErrUnsupported.Error()
			switch mode {
			case "server-changed":
				want = ErrIdentity.Error()
			case "invalid":
				want = controlplane.ErrRuntimeMetadata.Error()
			case "upgrade":
				want = controlplane.ErrRuntimeUpgrade.Error()
			}
			if status.Reason != want {
				t.Fatalf("reason %q, want %q", status.Reason, want)
			}
			if want == ErrUnsupported.Error() && status.Supported {
				t.Fatal("withdrawn remote support was still advertised")
			}
			select {
			case <-first.Done():
			default:
				t.Fatal("untrusted configuration retained the old endpoint")
			}
			if mode == "server-changed" {
				// 另一个控制面身份不能自动接管原设备，不能退化为普通发现重试。
				time.Sleep(100 * time.Millisecond)
				if calls.Load() != 1 {
					t.Fatal("changed server identity retried without user action")
				}
				return
			}
			deadline := time.Now().Add(time.Second)
			for calls.Load() < 2 && time.Now().Before(deadline) {
				time.Sleep(5 * time.Millisecond)
			}
			if calls.Load() < 2 {
				t.Fatal("discovery stopped permanently after a recoverable configuration failure")
			}
			if tokenCalls.Load() != beforeTokens {
				t.Fatal("invalid discovery attempted authenticated publication")
			}
			refreshing.Store(false)
			recovered := serviceWait(t, s, "online")
			if recovered.Reason != "" || recovered.Device.Identity != initial.Device.Identity || recovered.Device.PublicKey != initial.Device.PublicKey || recovered.Device.Generation != initial.Device.Generation || !recovered.Device.Enabled {
				t.Fatal("discovery recovery changed identity or the user switch", recovered)
			}
		})
	}
}

func TestServiceDiscoveryRecoveryHonorsRevocationAndPause(t *testing.T) {
	for _, action := range []string{"revoke", "pause", "disable"} {
		t.Run(action, func(t *testing.T) {
			f := serviceSetup(t)
			discover := f.options.Discover
			var unavailable atomic.Bool
			f.options.Discover = func(ctx context.Context) (*controlplane.RuntimeMetadata, error) {
				if unavailable.Load() {
					return nil, controlplane.ErrRuntimeMetadata
				}
				return discover(ctx)
			}
			s, _ := onlineService(t, f)
			unavailable.Store(true)
			s.Refresh()
			status := serviceWait(t, s, "error")
			switch action {
			case "revoke":
				if err := f.options.Revoke(t.Context(), f.stateOptions.Identity.MachineID, status.Device.RegistrationVersion); err != nil {
					t.Fatal(err)
				}
			case "pause":
				s.Pause()
			case "disable":
				if _, err := s.SetEnabled(t.Context(), false); err != nil {
					t.Fatal(err)
				}
			}
			unavailable.Store(false)
			if action == "revoke" {
				deadline := time.Now().Add(time.Second)
				for s.Status().Reason != "device_revoked" && time.Now().Before(deadline) {
					time.Sleep(5 * time.Millisecond)
				}
				if current := s.Status(); current.Phase != "error" || current.Reason != "device_revoked" {
					t.Fatal("discovery recovery revived a revoked device", current)
				}
			}
			time.Sleep(100 * time.Millisecond)
			current := s.Status()
			if current.Phase == "online" || action == "pause" && current.Phase != "paused" || action == "disable" && current.Device.Enabled {
				t.Fatal("recovery overrode explicit access shutdown", current)
			}
		})
	}
}

func TestServiceOldServerWithoutEnabledStateDoesNotPollOrRequestCredentials(t *testing.T) {
	f := serviceSetup(t)
	var calls, tokens atomic.Int32
	f.options.Discover = func(context.Context) (*controlplane.RuntimeMetadata, error) {
		calls.Add(1)
		return nil, nil
	}
	f.options.AccessToken = func(context.Context) (string, error) {
		tokens.Add(1)
		return "", ErrCredentials
	}
	s := newServiceForTest(t, f.options)
	status := serviceWait(t, s, "unsupported")
	time.Sleep(100 * time.Millisecond)
	if calls.Load() != 1 || tokens.Load() != 0 || status.Device != nil {
		t.Fatal("old-server compatibility started background publication or discovery retries", status)
	}
}

func TestServiceRefreshCannotRevivePausedOrRevokedAccess(t *testing.T) {
	for _, revoke := range []bool{false, true} {
		name := "pause"
		if revoke {
			name = "revoke"
		}
		t.Run(name, func(t *testing.T) {
			f := serviceSetup(t)
			discover := f.options.Discover
			f.options.DiscoveryInterval = time.Hour
			var block atomic.Bool
			var blockOnce sync.Once
			started, release, returned := make(chan struct{}), make(chan struct{}), make(chan struct{})
			unblock := func() { blockOnce.Do(func() { close(release) }) }
			t.Cleanup(unblock)
			f.options.Discover = func(ctx context.Context) (*controlplane.RuntimeMetadata, error) {
				metadata, err := discover(ctx)
				if block.CompareAndSwap(true, false) {
					close(started)
					// 故意忽略取消，模拟已读完但尚未交回的旧响应。
					<-release
					metadata.Features["terminal_ws"] = true
					close(returned)
				}
				return metadata, err
			}
			s, first := onlineService(t, f)
			block.Store(true)
			s.Refresh()
			select {
			case <-started:
			case <-time.After(time.Second):
				t.Fatal("refresh did not start")
			}
			// 连续刷新只能排队一个请求，不能创建并行发现循环。
			for range 100 {
				s.Refresh()
			}
			if len(s.refresh) != 1 {
				t.Fatal("refresh requests were not coalesced")
			}
			if revoke {
				status := s.Status()
				if err := f.options.Revoke(t.Context(), f.stateOptions.Identity.MachineID, status.Device.RegistrationVersion); err != nil {
					t.Fatal(err)
				}
			} else {
				s.Pause()
			}
			select {
			case <-first.Done():
			case <-time.After(time.Second):
				t.Fatal("pause or revocation did not close the endpoint")
			}
			unblock()
			<-returned
			if revoke {
				status := serviceWait(t, s, "error")
				if status.Reason != "device_revoked" {
					t.Fatal("metadata change concealed revocation", status)
				}
			} else {
				time.Sleep(100 * time.Millisecond)
				if status := s.Status(); status.Phase != "paused" {
					t.Fatal("late metadata response resumed paused access", status)
				}
			}
		})
	}
}
