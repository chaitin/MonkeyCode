// [INPUT]: 依赖控制面能力发现、账号 token 提供器和本机设备状态。
// [OUTPUT]: 提供异步设备身份绑定、持久确认回调、状态查询、暂停与关闭；认证错误映射为明确状态，存储日志保留脱敏阶段。
// [POS]: 托管和独立 runtime 的身份生命周期；只认证，不建立业务隧道。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package remote

import (
	"context"
	"errors"
	"net/http"
	"runtime"
	"sync"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/tunnel"
	"github.com/google/uuid"
)

type BindingOptions struct {
	ProfileDir     string
	CredentialsDir string
	DeploymentMode string
	ExecutionSeed  []byte
	ServerURL      string
	UserID         string
	MachineID      string
	DeviceName     string
	DataKey        []byte
	BootID         string
	Discover       func(context.Context) (*controlplane.RuntimeMetadata, error)
	AccessToken    func(context.Context) (string, error)
	HTTPClient     *http.Client
	Log            func(string)
	// 当前进程已校验并持久化服务端的设备绑定回执；不等待数据通道附着。
	OnBound func()
}

type BindingStatus struct {
	Phase  string    `json:"phase"`
	Reason string    `json:"reason,omitempty"`
	Device *Snapshot `json:"device,omitempty"`
}

type bindingAttempt struct {
	ctx    context.Context
	cancel context.CancelFunc
}

type Binding struct {
	opts    BindingOptions
	bootID  string
	mu      sync.Mutex
	pending *bindingAttempt
	status  BindingStatus
	closed  bool
}

func NewBinding(options BindingOptions) *Binding {
	options.DataKey = append([]byte(nil), options.DataKey...)
	options.ExecutionSeed = append([]byte(nil), options.ExecutionSeed...)
	boot := options.BootID
	if boot == "" {
		boot = uuid.NewString()
	}
	return &Binding{opts: options, bootID: boot, status: BindingStatus{Phase: "idle"}}
}

// Refresh 取消旧尝试；迟到结果不能覆盖重新登录后的状态。
func (b *Binding) Refresh() {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.closed {
		return
	}
	if b.pending != nil {
		b.pending.cancel()
	}
	ctx, cancel := context.WithCancel(context.Background())
	attempt := &bindingAttempt{ctx, cancel}
	b.pending = attempt
	b.status = BindingStatus{Phase: "checking"}
	go b.run(attempt)
}

func (b *Binding) Status() BindingStatus {
	b.mu.Lock()
	defer b.mu.Unlock()
	status := b.status
	if status.Device != nil {
		copy := *status.Device
		status.Device = &copy
	}
	return status
}

func (b *Binding) Pause() { b.stop(false) }
func (b *Binding) Close() { b.stop(true) }
func (b *Binding) stop(closed bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.pending != nil {
		b.pending.cancel()
		b.pending = nil
	}
	b.closed = b.closed || closed
	b.status = BindingStatus{Phase: "idle"}
}

func (b *Binding) publish(attempt *bindingAttempt, status BindingStatus, err error) {
	b.mu.Lock()
	if b.pending != attempt || attempt.ctx.Err() != nil || b.closed {
		b.mu.Unlock()
		return
	}
	b.status = status
	b.mu.Unlock()
	if status.Reason != "" && b.opts.Log != nil {
		message := "device binding: " + status.Reason
		var failure *stateError
		if errors.As(err, &failure) {
			message += ": " + failure.Error()
		}
		b.opts.Log(message)
	}
}

func (b *Binding) run(attempt *bindingAttempt) {
	defer attempt.cancel()
	status, err := b.bind(attempt.ctx)
	if err != nil {
		status = BindingStatus{Phase: "error", Reason: bindingReason(err)}
	}
	b.publish(attempt, status, err)
}

func (b *Binding) bind(ctx context.Context) (BindingStatus, error) {
	if b.opts.Discover == nil || b.opts.AccessToken == nil {
		return BindingStatus{}, ErrState
	}
	metadata, err := b.opts.Discover(ctx)
	if err != nil {
		return BindingStatus{}, err
	}
	if err := ctx.Err(); err != nil {
		return BindingStatus{}, err
	}
	if metadata == nil || !metadata.Features["device_binding"] {
		return BindingStatus{Phase: "unsupported"}, nil
	}
	token, err := b.opts.AccessToken(ctx)
	if err != nil {
		return BindingStatus{}, err
	}
	if token == "" {
		return BindingStatus{}, ErrCredentials
	}
	if err := ctx.Err(); err != nil {
		return BindingStatus{}, err
	}
	state, err := OpenState(b.opts.stateOptions(metadata.ServerID))
	if err != nil {
		return BindingStatus{}, err
	}
	return b.bindState(ctx, metadata, state, token)
}

func (b *Binding) bindState(ctx context.Context, metadata *controlplane.RuntimeMetadata, state *State, token string) (BindingStatus, error) {
	connection, err := state.Dial(ctx, ConnectionOptions{
		BridgeURL: metadata.BridgeURL, Token: token, HTTPClient: b.opts.HTTPClient,
		OnReady: b.opts.OnBound,
		Hello:   tunnel.Hello{Type: "hello", Version: tunnel.Version, Channel: "control", Intent: "bind_identity", BootID: b.bootID, DisplayName: b.opts.DeviceName, Platform: runtime.GOOS, Arch: runtime.GOARCH, DeploymentMode: b.opts.deploymentMode()},
	})
	if err != nil {
		return BindingStatus{}, err
	}
	defer connection.Close()
	status, err := state.Snapshot()
	if err != nil {
		return BindingStatus{}, err
	}
	return BindingStatus{Phase: "bound", Device: &status}, nil
}

// 界面只输出已知原因码；状态 I/O 归为存储故障，不误导用户重新登录。
func bindingReason(err error) string {
	for _, known := range []error{ErrState, ErrIdentity, ErrCredentials, ErrStateChanged, controlplane.ErrRuntimeMetadata, controlplane.ErrRuntimeUpgrade, tunnel.ErrMessage} {
		if errors.Is(err, known) {
			return known.Error()
		}
	}
	var stateFailure *stateError
	if errors.As(err, &stateFailure) {
		return ErrState.Error()
	}
	var failed *tunnel.Failure
	if errors.As(err, &failed) {
		switch failed.Code {
		case "invalid_token":
			return ErrCredentials.Error()
		case "device_registration_conflict", "device_registration_changed", "device_identity_mismatch", "permission_denied", "authorization_state_unavailable", "device_grant_conflict", "invalid_device_proof":
			return failed.Code
		}
	}
	return "device_binding_failed"
}
