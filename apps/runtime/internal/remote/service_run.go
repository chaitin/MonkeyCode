// [INPUT]: 依赖服务状态代次、可信发现、设备开关和 endpoint 生命周期。
// [OUTPUT]: 核对设备身份，执行绑定、撤销和发布重连。独立 runtime 发布时携带构建版本；上线后重置退避，保留隧道中断和发布拒绝原因。
// [POS]: Service 的后台协调循环；在线能力变化重建隧道，沿用授权和开关，控制 ready 落盘后才消费恢复意图。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package remote

import (
	"context"
	"errors"
	"fmt"
	"math/rand/v2"
	"runtime"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/tunnel"
)

var errEndpointChanged = errors.New("remote endpoint configuration changed")

// 发布结果和绑定回执只属于当前凭据、当前启停代次。
type serviceRun struct {
	restoreRevoked bool
	identityBound  bool
	publishDenied  error
	bindErr        error
}

func (s *Service) run(ctx context.Context, generation uint64, restore bool) {
	delay := s.opts.RetryMin
	run := serviceRun{restoreRevoked: restore}
	for ctx.Err() == nil && s.current(generation) {
		run.bindErr = nil
		err := s.reconcile(ctx, generation, &run)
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
		if status.Phase == "online" {
			delay = s.opts.RetryMin
		}
		status.Reason = serviceReason(err)
		if run.publishDenied != nil {
			status.Reason = serviceReason(run.publishDenied)
		}
		if errors.Is(err, ErrUnsupported) {
			status.Supported = false
		}
		// 界面只认原因码；具体错误只进日志，排查时才知道是握手、租约还是时钟
		s.logError(err)
		if status.Device != nil && status.Device.PendingRevoke {
			status.Phase = "revocation_pending"
		} else {
			status.Phase = "error"
		}
		// 开启意图与待撤销记录驱动发现重试；身份和凭据不符仍终止恢复。
		retryDiscovery := status.Device != nil && (status.Device.Enabled || status.Device.PendingRevoke) &&
			(errors.Is(err, ErrUnsupported) || errors.Is(err, controlplane.ErrRuntimeMetadata) || errors.Is(err, controlplane.ErrRuntimeUpgrade))
		status.Retrying = !terminalServiceError(err) || retryDiscovery
		if run.bindErr != nil {
			s.logError(run.bindErr)
			status.Retrying = !terminalServiceError(run.bindErr)
		}
		s.update(generation, status)
		if !status.Retrying {
			return
		}
		wait := delay + time.Duration(rand.Int64N(int64(delay/4+1)))
		if s.opts.Log != nil {
			s.opts.Log(fmt.Sprintf("remote retry: delay_ms=%d", wait.Milliseconds()))
		}
		timer := time.NewTimer(wait)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-s.refresh:
			timer.Stop()
			delay = s.opts.RetryMin
			continue
		case <-timer.C:
		}
		delay = min(delay*2, s.opts.RetryMax)
	}
}

func (s *Service) reconcile(ctx context.Context, generation uint64, run *serviceRun) error {
	if s.opts.Discover == nil || s.opts.AccessToken == nil {
		return ErrUnsupported
	}
	state, err := s.loadStored()
	if err != nil {
		return err
	}
	if state != nil && run.publishDenied == nil {
		value, err := state.Snapshot()
		if err != nil {
			return err
		}
		s.update(generation, ServiceStatus{Phase: "checking", Device: &value})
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
		if status.Device != nil && (status.Device.Enabled || status.Device.PendingRevoke) {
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
		bound, revokeErr := s.syncRevoke(ctx, state, metadata)
		s.op.Unlock()
		run.identityBound = run.identityBound || bound
		if revokeErr != nil {
			return revokeErr
		}
		value, err = state.Snapshot()
		if err != nil {
			return err
		}
	}
	if !value.Enabled {
		if metadata.Features["device_binding"] && !run.identityBound {
			bound, err := s.bindIdentity(ctx, metadata, state)
			if err != nil {
				return err
			}
			value = *bound.Device
		}
		s.update(generation, ServiceStatus{Phase: "disabled", Supported: s.opts.supports(metadata), Device: &value})
		return nil
	}
	var endpoint *Endpoint
	if run.publishDenied != nil {
		err = run.publishDenied
	} else if s.opts.supports(metadata) {
		s.update(generation, ServiceStatus{Phase: "connecting", Supported: true, Device: &value})
		hello := tunnel.Hello{Type: "hello", Version: tunnel.Version, Channel: "control", Intent: "publish",
			BootID: s.binding.bootID, DisplayName: s.opts.DeviceName, Platform: runtime.GOOS, Arch: runtime.GOARCH,
			DeploymentMode: s.opts.deploymentMode(), RestoreRevoked: run.restoreRevoked}
		if hello.DeploymentMode == Standalone {
			hello.RuntimeVersion = s.opts.RuntimeVersion
		}
		endpoint, err = StartEndpoint(ctx, EndpointOptions{State: state, Metadata: metadata, AccessToken: s.opts.AccessToken, HTTPClient: s.opts.HTTPClient, Handlers: s.opts.Handlers,
			Hello: hello,
			OnControlReady: func() {
				run.restoreRevoked = false
				run.identityBound = true
				s.mu.Lock()
				if !s.closed && s.generation == generation {
					s.status.RestoreRequired = false
				}
				s.mu.Unlock()
				if s.opts.OnBound != nil {
					s.opts.OnBound()
				}
			},
		})
	} else {
		err = ErrUnsupported
	}
	if err != nil {
		reason := serviceReason(err)
		if reason == "permission_denied" || reason == "device_revoked" {
			run.publishDenied = err
		}
		if ctx.Err() == nil && !run.identityBound && metadata.Features["device_binding"] &&
			(errors.Is(err, ErrUnsupported) || run.publishDenied != nil) {
			// 界面立即显示发布结果。身份绑定可独立重试，不能重新发布已被拒绝的设备。
			status := ServiceStatus{Phase: "error", Reason: reason, Supported: s.opts.supports(metadata), Device: &value, Retrying: true}
			s.update(generation, status)
			var bound BindingStatus
			bound, run.bindErr = s.bindIdentity(ctx, metadata, state)
			if run.bindErr == nil {
				run.identityBound = true
				status.Device = bound.Device
				s.update(generation, status)
			}
		}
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

func (s *Service) bindIdentity(ctx context.Context, metadata *controlplane.RuntimeMetadata, state *State) (BindingStatus, error) {
	token, err := s.opts.AccessToken(ctx)
	if err != nil {
		return BindingStatus{}, err
	}
	return s.binding.bindState(ctx, metadata, state, token)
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
	if !s.opts.supports(fresh) {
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
	if errors.Is(err, tunnel.ErrClosed) {
		return tunnel.ErrClosed.Error()
	}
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
