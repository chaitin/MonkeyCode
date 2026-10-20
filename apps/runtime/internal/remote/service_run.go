// [INPUT]: 依赖服务状态代次、可信发现、设备开关和 endpoint 生命周期。
// [OUTPUT]: 执行可取消的身份恢复、撤销重试、发布重连及发现异常后的退避恢复。
// [POS]: Service 的后台协调循环；在线能力变化重建隧道，沿用授权和开关，控制 ready 落盘后才消费恢复意图。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package remote

import (
	"context"
	"errors"
	"math/rand/v2"
	"runtime"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/tunnel"
)

var errEndpointChanged = errors.New("remote endpoint configuration changed")

func (s *Service) run(ctx context.Context, generation uint64, restore bool) {
	delay := s.opts.RetryMin
	for ctx.Err() == nil && s.current(generation) {
		err := s.reconcile(ctx, generation, &restore)
		if ctx.Err() != nil || !s.current(generation) {
			return
		}
		if err == nil {
			return
		}
		// 已核验的配置变化正常重连，不报授权故障，也不重新恢复已撤销的发布。
		if errors.Is(err, errEndpointChanged) {
			delay = s.opts.RetryMin
			continue
		}
		status := s.Status()
		status.Reason = serviceReason(err)
		if errors.Is(err, ErrUnsupported) {
			status.Supported = false
		}
		// 界面只认原因码；具体错误只进日志，排查时才知道是握手、租约还是时钟
		if s.opts.Log != nil {
			s.opts.Log("remote access: " + status.Reason + ": " + err.Error())
		}
		if status.Device != nil && status.Device.PendingRevoke {
			status.Phase = "revocation_pending"
		} else {
			status.Phase = "error"
		}
		s.update(generation, status)
		// 已保存的开启意图允许重新发现；身份、凭据和撤销错误仍终止恢复。
		retryDiscovery := status.Device != nil && status.Device.Enabled &&
			(errors.Is(err, ErrUnsupported) || errors.Is(err, controlplane.ErrRuntimeMetadata) || errors.Is(err, controlplane.ErrRuntimeUpgrade))
		if terminalServiceError(err) && !retryDiscovery {
			return
		}
		wait := delay + time.Duration(rand.Int64N(int64(delay/4+1)))
		timer := time.NewTimer(wait)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
		delay = min(delay*2, s.opts.RetryMax)
	}
}

func (s *Service) reconcile(ctx context.Context, generation uint64, restore *bool) error {
	if s.opts.Discover == nil || s.opts.AccessToken == nil {
		return ErrUnsupported
	}
	state, err := s.loadStored()
	if err != nil {
		return err
	}
	if state != nil {
		value, err := state.Snapshot()
		if err != nil {
			return err
		}
		s.update(generation, ServiceStatus{Phase: "checking", Device: &value})
		if value.PendingRevoke {
			s.op.Lock()
			if !s.current(generation) {
				s.op.Unlock()
				return context.Canceled
			}
			err = s.syncRevoke(ctx, state, nil)
			s.op.Unlock()
			if err != nil && !controlplane.IsStatus(err, 412) {
				return err
			}
		}
	}
	metadata, err := s.opts.Discover(ctx)
	if err != nil {
		return err
	}
	if ctx.Err() != nil || !s.current(generation) {
		return context.Canceled
	}
	if metadata == nil {
		status := s.Status()
		if status.Device != nil && status.Device.Enabled {
			return ErrUnsupported
		}
		status.Phase = "unsupported"
		status.Supported = false
		s.update(generation, status)
		return nil
	}
	state, err = s.openState(metadata)
	if err != nil {
		return err
	}
	s.mu.Lock()
	if s.generation == generation && !s.closed {
		s.state = state
	}
	s.mu.Unlock()
	value, err := state.Snapshot()
	if err != nil {
		return err
	}
	if value.PendingRevoke {
		s.op.Lock()
		if !s.current(generation) {
			s.op.Unlock()
			return context.Canceled
		}
		err = s.syncRevoke(ctx, state, metadata)
		s.op.Unlock()
		if err != nil {
			return err
		}
		value, err = state.Snapshot()
		if err != nil {
			return err
		}
	}
	if !value.Enabled {
		if metadata.Features["device_binding"] {
			token, err := s.opts.AccessToken(ctx)
			if err != nil {
				return err
			}
			if _, err = s.binding.bindState(ctx, metadata, state, token); err != nil {
				return err
			}
			value, err = state.Snapshot()
			if err != nil {
				return err
			}
		}
		s.update(generation, ServiceStatus{Phase: "disabled", Supported: metadata.Features["runtime_relay"] && metadata.Features["desktop_managed"], Device: &value})
		return nil
	}
	if !metadata.Features["runtime_relay"] || !metadata.Features["desktop_managed"] {
		return ErrUnsupported
	}
	s.update(generation, ServiceStatus{Phase: "connecting", Supported: true, Device: &value})
	endpoint, err := StartEndpoint(ctx, EndpointOptions{State: state, Metadata: metadata, AccessToken: s.opts.AccessToken, HTTPClient: s.opts.HTTPClient, Handlers: s.opts.Handlers,
		Hello:          tunnel.Hello{Type: "hello", Version: tunnel.Version, Channel: "control", Intent: "publish", BootID: s.binding.bootID, DisplayName: s.opts.DeviceName, Platform: runtime.GOOS, Arch: runtime.GOARCH, DeploymentMode: "desktop_managed", RestoreRevoked: *restore},
		OnControlReady: func() { *restore = false },
	})
	if err != nil {
		return err
	}
	defer endpoint.Close()
	s.mu.Lock()
	if s.closed || s.generation != generation || ctx.Err() != nil {
		s.mu.Unlock()
		return context.Canceled
	}
	s.endpoint = endpoint
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		if s.endpoint == endpoint {
			s.endpoint = nil
		}
		s.mu.Unlock()
	}()
	value, err = state.Snapshot()
	if err != nil {
		return err
	}
	s.update(generation, ServiceStatus{Phase: "online", Supported: true, Device: &value})
	discovery := time.NewTicker(s.opts.DiscoveryInterval)
	defer discovery.Stop()
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-endpoint.Done():
			err := endpoint.Err()
			if err == nil {
				err = tunnel.ErrClosed
			}
			return err
		case <-discovery.C:
		case <-s.refresh:
		}
		if err := s.refreshEndpoint(ctx, generation, endpoint, metadata); err != nil {
			return err
		}
	}
}

func (s *Service) refreshEndpoint(ctx context.Context, generation uint64, endpoint *Endpoint, metadata *controlplane.RuntimeMetadata) error {
	fresh, err := s.opts.Discover(ctx)
	if ctx.Err() != nil || !s.current(generation) {
		return context.Canceled
	}
	if err != nil {
		// 临时网络故障保留现有连接，访问租约仍独立核验；不兼容或无效声明停止访问。
		if terminalServiceError(err) {
			return err
		}
		return nil
	}
	if fresh == nil || !fresh.Features["runtime_relay"] || !fresh.Features["desktop_managed"] {
		return ErrUnsupported
	}
	if fresh.ServerID != metadata.ServerID {
		return ErrIdentity
	}
	if fresh.BridgeURL != metadata.BridgeURL || fresh.FilesOrigin != metadata.FilesOrigin || fresh.Features["terminal_ws"] != metadata.Features["terminal_ws"] {
		// 能力绑定在每次 ACP initialize 上；关闭旧访问后，客户端重连取得新能力。
		return errEndpointChanged
	}
	return endpoint.UpdateSigningKeys(fresh.SigningKeys)
}

func serviceReason(err error) string {
	if errors.Is(err, ErrUnsupported) {
		return ErrUnsupported.Error()
	}
	var failure *tunnel.Failure
	if errors.As(err, &failure) {
		switch failure.Code {
		case "device_revoked", "device_process_conflict":
			return failure.Code
		}
	}
	var api *controlplane.Error
	if errors.As(err, &api) {
		switch api.Code {
		case "permission_denied", "device_registration_changed", "authorization_state_unavailable":
			return api.Code
		}
	}
	if errors.Is(err, access.ErrRevoked) {
		return "device_revoked"
	}
	return bindingReason(err)
}
func terminalServiceError(err error) bool {
	for _, value := range []error{ErrUnsupported, ErrIdentity, ErrCredentials, ErrState, ErrStateChanged, ErrDisabled, access.ErrRevoked, controlplane.ErrRuntimeUpgrade, controlplane.ErrRuntimeMetadata} {
		if errors.Is(err, value) {
			return true
		}
	}
	var failure *tunnel.Failure
	if errors.As(err, &failure) {
		return failure.Code != "authorization_state_unavailable" && failure.Code != "device_registration_changed"
	}
	return controlplane.IsStatus(err, 401) || controlplane.IsStatus(err, 403)
}
