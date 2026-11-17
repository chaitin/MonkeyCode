// [INPUT]: 依赖设备身份、用户开关、服务端发现、启动时 HTTP 传输、条件撤销和 endpoint。
// [OUTPUT]: 提供本机远程状态、显式启停、在线发现刷新和账号启停；本地开关沿用已有状态，联网连接和撤销复用发现与完整身份校验；显式变更共用故障日志。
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
	Phase     string                `json:"phase"`
	Supported bool                  `json:"supported"`
	Device    *Snapshot             `json:"device,omitempty"`
	Reason    string                `json:"reason,omitempty"`
	Clock     *access.ClockEstimate `json:"clock,omitempty"`
}

type ServiceOptions struct {
	BindingOptions
	Handlers httpserver.RemoteOptions
	Revoke   func(context.Context, string, uint64) error
	Changed  func(ServiceStatus)
	RetryMin time.Duration
	RetryMax time.Duration
	// 默认每分钟刷新在线发现；测试可缩短周期。
	DiscoveryInterval time.Duration
}

type Service struct {
	opts       ServiceOptions
	binding    *Binding
	mu         sync.Mutex
	op         sync.Mutex
	generation uint64
	cancel     context.CancelFunc
	endpoint   *Endpoint
	state      *State
	status     ServiceStatus
	closed     bool
	refresh    chan struct{}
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

func (s *Service) update(generation uint64, status ServiceStatus) {
	s.mu.Lock()
	if s.closed || s.generation != generation {
		s.mu.Unlock()
		return
	}
	s.status = copyStatus(status)
	s.mu.Unlock()
	if s.opts.Changed != nil {
		s.opts.Changed(copyStatus(status))
	}
}

func (s *Service) logError(err error) {
	if s.opts.Log != nil {
		s.opts.Log("remote access: " + serviceReason(err) + ": " + err.Error())
	}
}

func (s *Service) Start() {
	ctx, generation, err := s.interrupt()
	if err != nil {
		return
	}
	go s.run(ctx, generation, false)
}

// Refresh 在线时合并发现请求；配置不变就保留连接，未连接时沿用重试入口。
func (s *Service) Refresh() {
	s.mu.Lock()
	phase, closed := s.status.Phase, s.closed
	if !closed && phase == "online" {
		select {
		case s.refresh <- struct{}{}:
		default:
		}
	}
	s.mu.Unlock()
	if !closed && phase != "online" && phase != "connecting" && phase != "checking" {
		s.Start()
	}
}

// SetEnabled 只由本机用户入口调用；启用请求返回后后台连接，关闭请求先断开现有入口。
func (s *Service) SetEnabled(ctx context.Context, enabled bool) (ServiceStatus, error) {
	return s.change(ctx, enabled, true)
}

func (s *Service) change(ctx context.Context, enabled, resume bool) (ServiceStatus, error) {
	lifetime, generation, err := s.interrupt()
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
		s.logError(err)
		status := s.Status()
		status.Phase = "error"
		status.Reason = serviceReason(err)
		s.update(generation, status)
		return s.Status(), err
	}
	var metadata *controlplane.RuntimeMetadata
	if enabled {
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
				err = s.syncRevoke(ctx, state, metadata)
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
		s.logError(err)
		status := s.Status()
		status.Phase = "error"
		status.Reason = serviceReason(err)
		s.update(generation, status)
		return s.Status(), err
	}
	status := ServiceStatus{Phase: "disabled", Supported: metadata != nil && metadata.Features["runtime_relay"]}
	if state != nil {
		value, writeErr := state.SetEnabled(enabled)
		if writeErr != nil {
			s.logError(writeErr)
			status := s.Status()
			status.Phase = "error"
			status.Reason = serviceReason(writeErr)
			if value, readErr := state.Snapshot(); readErr == nil {
				status.Device = &value
			}
			s.update(generation, status)
			return s.Status(), writeErr
		}
		status.Device = &value
		if value.PendingRevoke {
			status.Phase = "revocation_pending"
		}
		if value.Enabled {
			status.Phase = "connecting"
		}
	}
	if !s.current(generation) {
		return s.Status(), ErrStateChanged
	}
	s.update(generation, status)
	if resume {
		go s.run(lifetime, generation, enabled)
	}
	return copyStatus(status), nil
}

// LoginChanged 关闭旧发布，再仅恢复设备身份；新登录不能自动恢复远程访问。
func (s *Service) LoginChanged(ctx context.Context) error {
	_, err := s.change(ctx, false, true)
	return err
}

// Logout 在撤销用户 OAuth 之前同步设备关闭；失败仍保留待同步状态。
func (s *Service) Logout(ctx context.Context) error {
	status, err := s.change(ctx, false, false)
	if err != nil || status.Device == nil || !status.Device.PendingRevoke {
		return err
	}
	s.op.Lock()
	defer s.op.Unlock()
	if s.opts.Discover == nil {
		return ErrUnsupported
	}
	metadata, err := s.opts.Discover(ctx)
	if err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if metadata == nil {
		return ErrUnsupported
	}
	state, err := s.openState(metadata)
	if err != nil {
		return err
	}
	return s.syncRevoke(ctx, state, metadata)
}

// Pause 用于账号切换或休眠；不改用户保存的开关。
func (s *Service) Pause() {
	_, generation, err := s.interrupt()
	if err == nil {
		status := s.Status()
		status.Phase = "paused"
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

func (s *Service) syncRevoke(ctx context.Context, state *State, metadata *controlplane.RuntimeMetadata) error {
	if s.opts.Revoke == nil {
		return ErrUnsupported
	}
	value, err := state.Snapshot()
	if err != nil || !value.PendingRevoke {
		return err
	}
	err = s.opts.Revoke(ctx, s.opts.MachineID, value.RegistrationVersion)
	if controlplane.IsStatus(err, 412) && metadata != nil && metadata.Features["device_binding"] {
		token, tokenErr := s.opts.AccessToken(ctx)
		if tokenErr != nil {
			return tokenErr
		}
		if _, bindErr := s.binding.bindState(ctx, metadata, state, token); bindErr != nil {
			return bindErr
		}
		value, err = state.Snapshot()
		if err != nil {
			return err
		}
		err = s.opts.Revoke(ctx, s.opts.MachineID, value.RegistrationVersion)
	}
	if err != nil {
		return err
	}
	return state.ConfirmRevoked(value.Generation)
}
