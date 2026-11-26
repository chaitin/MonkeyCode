// [INPUT]: 依赖设备身份、runtime 构建版本、用户开关、服务端发现、启动时 HTTP 传输、条件撤销和 endpoint。
// [OUTPUT]: 提供本机开关、重试状态及待恢复的服务端撤销。唤醒且已登录后按本机开关恢复连接。
// [POS]: 托管与独立执行端共用的生命周期入口；状态代次隔离迟到网络结果。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package remote

import (
	"context"
	"errors"
	"net/http"
	"sync"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/httpserver"
)

var ErrUnsupported = errors.New("remote_access_unsupported")

const (
	serviceChangeTimeout     = 15 * time.Second
	serviceDiscoveryInterval = time.Minute
)

type ServiceStatus struct {
	Phase     string `json:"phase"`
	Supported bool   `json:"supported"`
	// Retrying 描述错误后的后台重试；RestoreRequired 保留服务端已确认的撤销。
	Retrying        bool                  `json:"retrying"`
	RestoreRequired bool                  `json:"restoreRequired,omitempty"`
	Device          *Snapshot             `json:"device,omitempty"`
	Reason          string                `json:"reason,omitempty"`
	Clock           *access.ClockEstimate `json:"clock,omitempty"`
}

type ServiceOptions struct {
	BindingOptions
	RuntimeVersion string
	Handlers       httpserver.RemoteOptions
	Revoke         func(context.Context, string, uint64) error
	Changed        func(ServiceStatus)
	RetryMin       time.Duration
	RetryMax       time.Duration
	// 默认每分钟刷新在线发现；测试可缩短周期。
	DiscoveryInterval time.Duration
}

type Service struct {
	opts    ServiceOptions
	binding *Binding
	// lifecycle 串行凭据切换、自动启动和本机关闭落盘。启用的网络发现可被关闭打断。
	lifecycle         sync.Mutex
	credentialsPaused bool
	suspended         bool
	mu                sync.Mutex
	op                sync.Mutex
	generation        uint64
	cancel            context.CancelFunc
	endpoint          *Endpoint
	state             *State
	status            ServiceStatus
	closed            bool
	refresh           chan struct{}
}

func NewService(options ServiceOptions) *Service {
	options.DataKey = append([]byte(nil), options.DataKey...)
	options.ExecutionSeed = append([]byte(nil), options.ExecutionSeed...)
	// 后台拨号可能正在取消；退出时不再读取已被命令恢复的全局传输。
	client := http.DefaultClient
	if options.HTTPClient != nil {
		client = options.HTTPClient
	}
	copied := *client
	if copied.Transport == nil {
		copied.Transport = http.DefaultTransport
	}
	options.HTTPClient = &copied
	if options.RetryMin <= 0 {
		options.RetryMin = time.Second
	}
	if options.RetryMax < options.RetryMin {
		options.RetryMax = 30 * time.Second
	}
	if options.DiscoveryInterval <= 0 {
		options.DiscoveryInterval = serviceDiscoveryInterval
	}
	return &Service{opts: options, binding: NewBinding(options.BindingOptions), status: ServiceStatus{Phase: "idle"}, refresh: make(chan struct{}, 1)}
}

func (s *Service) Status() ServiceStatus {
	s.mu.Lock()
	value, endpoint := copyStatus(s.status), s.endpoint
	s.mu.Unlock()
	if endpoint != nil && endpoint.leases != nil {
		value.Clock = endpoint.leases.ClockDiagnostics()
	}
	return value
}
func copyStatus(status ServiceStatus) ServiceStatus {
	if status.Device != nil {
		value := *status.Device
		status.Device = &value
	}
	return status
}
func (s *Service) current(generation uint64) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return !s.closed && s.generation == generation
}

// interrupt 先撤销所有本机访问。调用方之后才能做落盘或等待网络。
func (s *Service) interrupt() (context.Context, uint64, error) {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return nil, 0, ErrDisabled
	}
	s.generation++
	if s.cancel != nil {
		s.cancel()
	}
	endpoint := s.endpoint
	s.endpoint = nil
	ctx, cancel := context.WithCancel(context.Background())
	s.cancel = cancel
	generation := s.generation
	s.mu.Unlock()
	if endpoint != nil {
		endpoint.Close()
	}
	return ctx, generation, nil
}

func (s *Service) update(generation uint64, status ServiceStatus) ServiceStatus {
	s.mu.Lock()
	if s.closed || s.generation != generation {
		current := copyStatus(s.status)
		s.mu.Unlock()
		return current
	}
	// 服务端撤销独立于本次故障。关闭本机开关或收到发布回执才清除。
	status.RestoreRequired = (s.status.RestoreRequired || status.Reason == "device_revoked") &&
		(status.Device == nil || status.Device.Enabled)
	if status.Phase != "error" && status.Phase != "revocation_pending" {
		status.Retrying = false
	}
	s.status = copyStatus(status)
	s.mu.Unlock()
	if s.opts.Changed != nil {
		s.opts.Changed(copyStatus(status))
	}
	return status
}

func (s *Service) logError(err error) {
	if s.opts.Log != nil {
		s.opts.Log("remote access: " + serviceReason(err) + ": " + err.Error())
	}
}

func (s *Service) Start() {
	s.lifecycle.Lock()
	defer s.lifecycle.Unlock()
	s.suspended = false
	if !s.credentialsPaused {
		s.startLocked()
	}
}

func (s *Service) startLocked() {
	ctx, generation, err := s.interrupt()
	if err != nil {
		return
	}
	go s.run(ctx, generation, false)
}

// Refresh 合并在线发现或唤醒正在退避的重试，保留当前发布授权。工作已停止时重新核验。
func (s *Service) Refresh() {
	s.lifecycle.Lock()
	defer s.lifecycle.Unlock()
	if s.credentialsPaused || s.suspended {
		return
	}
	s.mu.Lock()
	phase, closed, retrying := s.status.Phase, s.closed, s.status.Retrying
	if !closed && (phase == "online" || retrying) {
		select {
		case s.refresh <- struct{}{}:
		default:
		}
	}
	s.mu.Unlock()
	if !closed && !retrying && phase != "online" && phase != "connecting" && phase != "checking" {
		s.startLocked()
	}
}

// SetEnabled 只由本机用户入口调用；启用请求返回后后台连接，关闭请求先断开现有入口。
func (s *Service) SetEnabled(ctx context.Context, enabled bool) (ServiceStatus, error) {
	return s.change(ctx, &enabled)
}

// enabled 为 nil 时只重读用户意图，不改写开关，也不申请恢复已撤销的访问。
func (s *Service) change(ctx context.Context, enabled *bool) (ServiceStatus, error) {
	s.lifecycle.Lock()
	if enabled == nil {
		s.credentialsPaused = false
	}
	resume := !s.credentialsPaused && !s.suspended
	explicitEnable := enabled != nil && *enabled
	if explicitEnable && !resume {
		status := s.Status()
		err := ErrDisabled
		if s.credentialsPaused {
			err = ErrCredentials
			status.Reason = ErrCredentials.Error()
		}
		s.lifecycle.Unlock()
		return status, err
	}
	lifetime, generation, err := s.interrupt()
	if explicitEnable {
		if err == nil {
			status := s.Status()
			status.Phase, status.Reason = "checking", ""
			s.update(generation, status)
		}
		s.lifecycle.Unlock()
	} else {
		defer s.lifecycle.Unlock()
	}
	if err != nil {
		return s.Status(), err
	}
	s.op.Lock()
	defer s.op.Unlock()
	if !s.current(generation) {
		return s.Status(), ErrStateChanged
	}
	ctx, cancel := context.WithTimeout(ctx, serviceChangeTimeout)
	defer cancel()
	stop := context.AfterFunc(lifetime, cancel)
	defer stop()
	state, err := s.loadStored()
	if err != nil {
		return s.changeFailed(generation, nil, err)
	}
	var metadata *controlplane.RuntimeMetadata
	if explicitEnable {
		if s.opts.Discover == nil {
			err = ErrUnsupported
		} else {
			metadata, err = s.opts.Discover(ctx)
		}
		if err == nil {
			err = ctx.Err()
		}
		if err == nil && !s.opts.supports(metadata) {
			err = ErrUnsupported
		}
		if err == nil {
			state, err = s.openState(metadata)
		}
		if err == nil {
			var value Snapshot
			value, err = state.Snapshot()
			if err == nil && value.PendingRevoke {
				_, err = s.syncRevoke(ctx, state, metadata)
			}
		}
		if err == nil {
			err = ctx.Err()
		}
	}
	if err == nil && !s.current(generation) {
		err = ErrStateChanged
	}
	if err != nil {
		return s.changeFailed(generation, state, err)
	}
	status := ServiceStatus{Phase: "checking", Supported: s.opts.supports(metadata)}
	if state != nil {
		var value Snapshot
		var writeErr error
		if enabled == nil {
			value, writeErr = state.Snapshot()
		} else {
			value, writeErr = state.SetEnabled(*enabled)
		}
		if writeErr != nil {
			return s.changeFailed(generation, state, writeErr)
		}
		status.Device = &value
		status.Phase = "disabled"
		if value.PendingRevoke {
			status.Phase = "revocation_pending"
		}
		if value.Enabled {
			status.Phase = "connecting"
		}
	}
	if !resume {
		status.Phase = "paused"
	}
	if !s.current(generation) {
		return s.Status(), ErrStateChanged
	}
	status = s.update(generation, status)
	if resume {
		go s.run(lifetime, generation, explicitEnable)
	}
	return status, nil
}

func (s *Service) changeFailed(generation uint64, state *State, err error) (ServiceStatus, error) {
	s.logError(err)
	status := s.Status()
	status.Phase, status.Reason, status.Retrying = "error", serviceReason(err), false
	if state != nil {
		if value, readErr := state.Snapshot(); readErr == nil {
			status.Device = &value
		}
	}
	return s.update(generation, status), err
}

// LoginChanged 关闭旧连接，保留本机开关；用新凭据重验身份和权限，不恢复已撤销的访问。
func (s *Service) LoginChanged(ctx context.Context) error {
	_, err := s.change(ctx, nil)
	return err
}

// PauseCredentials 在退出或更换凭据前断开连接。只有 LoginChanged 能恢复连接。
func (s *Service) PauseCredentials() {
	s.lifecycle.Lock()
	defer s.lifecycle.Unlock()
	s.credentialsPaused = true
	s.pause()
}

// Pause 暂停当前连接，唤醒后由 Start 重新核对凭据和开关。
func (s *Service) Pause() {
	s.lifecycle.Lock()
	defer s.lifecycle.Unlock()
	s.suspended = true
	s.pause()
}

func (s *Service) pause() {
	_, generation, err := s.interrupt()
	if err == nil {
		status := s.Status()
		status.Phase = "paused"
		status.Reason = ""
		s.update(generation, status)
	}
}
func (s *Service) Close() {
	s.mu.Lock()
	s.closed = true
	s.generation++
	if s.cancel != nil {
		s.cancel()
	}
	endpoint := s.endpoint
	s.endpoint = nil
	s.mu.Unlock()
	if endpoint != nil {
		endpoint.Close()
	}
}

func (s *Service) loadStored() (*State, error) {
	s.mu.Lock()
	state := s.state
	s.mu.Unlock()
	if state != nil {
		return state, nil
	}
	return LoadStoredState(s.opts.stateOptions(""))
}
func (s *Service) openState(metadata *controlplane.RuntimeMetadata) (*State, error) {
	return OpenState(s.opts.stateOptions(metadata.ServerID))
}

func (s *Service) syncRevoke(ctx context.Context, state *State, metadata *controlplane.RuntimeMetadata) (bound bool, err error) {
	if s.opts.Revoke == nil {
		return false, ErrUnsupported
	}
	value, err := state.Snapshot()
	if err != nil || !value.PendingRevoke {
		return false, err
	}
	err = s.opts.Revoke(ctx, s.opts.MachineID, value.RegistrationVersion)
	if err != nil && metadata != nil && metadata.Features["device_binding"] &&
		(controlplane.IsStatus(err, http.StatusPreconditionFailed) || serviceReason(err) == "permission_denied") {
		// 新凭据可能尚未绑定。确认本机身份后只重试一次条件撤销。
		if _, bindErr := s.bindIdentity(ctx, metadata, state); bindErr != nil {
			return false, bindErr
		}
		bound = true
		value, err = state.Snapshot()
		if err != nil {
			return bound, err
		}
		err = s.opts.Revoke(ctx, s.opts.MachineID, value.RegistrationVersion)
	}
	if err != nil {
		return bound, err
	}
	return bound, state.ConfirmRevoked(value.Generation)
}
