// [INPUT]: 依赖已启用设备状态、可信发现结果、token 提供器和远程业务回调。
// [OUTPUT]: 提供控制发布和数据附着。数据重连时授权状态暂不可读则沿用原代次重试。事件流终止时取消整个代次并保留首个关闭原因。
// [POS]: 执行端已授权发布的生命周期；不承担界面开关或宿主进程监督。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package remote

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"sync"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/httpserver"
	"github.com/chaitin/MonkeyAI/runtime/internal/tunnel"
)

type EndpointOptions struct {
	State       *State
	Metadata    *controlplane.RuntimeMetadata
	Hello       tunnel.Hello
	AccessToken func(context.Context) (string, error)
	HTTPClient  *http.Client
	Handlers    httpserver.RemoteOptions
	// 控制 ready 已校验并落盘；后续 ready_ack 或数据附着失败也不能重复恢复授权。
	OnControlReady func()
	// 可缩短核验周期，不能大于协议约定的 20 秒。
	RenewInterval time.Duration
}

type Endpoint struct {
	opts        EndpointOptions
	ctx         context.Context
	cancel      context.CancelCauseFunc
	control     *tunnel.Connection
	client      *controlClient
	leases      *access.Manager
	verifier    *access.Verifier
	controlHTTP *httpserver.RemoteServer
	mu          sync.Mutex
	data        *tunnel.Connection
	dataHTTP    *httpserver.RemoteServer
	refreshing  map[string]bool
	done        chan struct{}
	once        sync.Once
}

// StartEndpoint 只接受已经明确启用的 State；调用方负责能力发现和本机用户授权。
func StartEndpoint(ctx context.Context, options EndpointOptions) (*Endpoint, error) {
	if options.State == nil || options.Metadata == nil || options.AccessToken == nil || options.Hello.Channel != "control" || options.Hello.Intent != "publish" {
		return nil, ErrState
	}
	if options.RenewInterval == 0 {
		options.RenewInterval = access.RenewInterval
	}
	if options.RenewInterval <= 0 || options.RenewInterval > access.RenewInterval {
		return nil, ErrState
	}
	if options.Metadata.ServerID != options.State.id.ServerID {
		return nil, ErrIdentity
	}
	metadata := *options.Metadata
	metadata.SigningKeys = slices.Clone(options.Metadata.SigningKeys)
	options.Metadata = &metadata
	options.Handlers.Features = httpserver.Features{Terminal: metadata.Features["terminal_ws"]}
	verifier, err := access.NewVerifier(options.State.server, options.Metadata.SigningKeys)
	if err != nil {
		return nil, err
	}
	lifetime, cancel := context.WithCancelCause(ctx)
	e := &Endpoint{opts: options, ctx: lifetime, cancel: cancel, done: make(chan struct{}), refreshing: map[string]bool{}}
	e.verifier = verifier
	success := false
	defer func() {
		if !success {
			e.Close()
		}
	}()
	token, err := options.AccessToken(lifetime)
	if err != nil {
		return nil, err
	}
	if token == "" {
		return nil, ErrCredentials
	}
	e.control, err = options.State.Dial(lifetime, ConnectionOptions{BridgeURL: options.Metadata.BridgeURL, Token: token, Hello: options.Hello, HTTPClient: options.HTTPClient, OnReady: options.OnControlReady})
	if err != nil {
		return nil, err
	}
	ready := e.control.Ready()
	e.leases, err = access.NewManager(access.ManagerOptions{Identity: options.State.id, BootID: options.Hello.BootID, Epoch: ready.LeaseEpoch, GrantVersion: ready.GrantVersion, Verifier: verifier})
	if err != nil {
		return nil, err
	}
	e.client = newControlClient(e.control.Streams, e.leases)
	watchReady := make(chan struct{})
	// 从发布开始就将事件流与整个代次绑定，数据握手期间也能及时响应关闭或撤销。
	go func() { cancel(e.client.watch(lifetime, watchReady, e.refresh)) }()
	select {
	case <-watchReady:
	case <-lifetime.Done():
		return nil, context.Cause(lifetime)
	}
	handlers := options.Handlers
	handlers.Leases, handlers.Exchange = e.leases, e.client.exchange
	handlers.FileAccess = e
	// 控制通道只装配 ACP，新增 HTTP 正文入口也不能默认进入控制连接。
	controlHandlers := httpserver.RemoteOptions{Leases: e.leases, Exchange: e.client.exchange, FileAccess: e, ACP: handlers.ACP, Log: handlers.Log, Features: handlers.Features}
	e.controlHTTP, err = httpserver.StartRemote(e.control.Streams, controlHandlers)
	if err != nil {
		return nil, err
	}
	err = e.connectData()
	if cause := context.Cause(lifetime); cause != nil {
		return nil, cause
	}
	if err != nil {
		return nil, err
	}
	success = true
	go e.run()
	return e, nil
}

func (e *Endpoint) Ready() tunnel.Ready   { return e.control.Ready() }
func (e *Endpoint) Done() <-chan struct{} { return e.done }
func (e *Endpoint) Err() error {
	err := context.Cause(e.ctx)
	if err == context.Canceled {
		return nil
	}
	return err
}
func (e *Endpoint) UpdateSigningKeys(keys []access.SigningKey) error {
	return e.verifier.ReplaceKeys(keys)
}

func (e *Endpoint) refresh(id string) {
	e.mu.Lock()
	if e.ctx.Err() != nil || e.refreshing[id] || len(e.refreshing) >= access.MaxConnections {
		e.mu.Unlock()
		return
	}
	e.refreshing[id] = true
	e.mu.Unlock()
	go func() {
		defer func() { e.mu.Lock(); delete(e.refreshing, id); e.mu.Unlock() }()
		ctx, cancel := context.WithTimeout(e.ctx, tunnel.ControlTimeout)
		defer cancel()
		_ = e.leases.Refresh(ctx, id, e.client.exchange)
	}()
}

func (e *Endpoint) connectData() error {
	token, err := e.opts.AccessToken(e.ctx)
	if err != nil {
		return err
	}
	if token == "" {
		return ErrCredentials
	}
	hello := e.opts.Hello
	hello.Channel, hello.Intent, hello.RestoreRevoked = "data", "attach", false
	hello.LeaseEpoch = e.control.Ready().LeaseEpoch
	connection, err := e.opts.State.Dial(e.ctx, ConnectionOptions{BridgeURL: e.opts.Metadata.BridgeURL, Token: token, Hello: hello, HTTPClient: e.opts.HTTPClient})
	if err != nil {
		return err
	}
	handlers := e.opts.Handlers
	handlers.ACP, handlers.Leases, handlers.Exchange = nil, e.leases, e.client.exchange
	handlers.FileAccess = e
	server, err := httpserver.StartRemote(connection.Streams, handlers)
	if err != nil {
		connection.Close()
		return err
	}
	if err := e.client.dataReady(e.ctx, hello.LeaseEpoch); err != nil {
		server.Close()
		connection.Close()
		return err
	}
	e.mu.Lock()
	if e.ctx.Err() != nil {
		e.mu.Unlock()
		server.Close()
		connection.Close()
		return e.ctx.Err()
	}
	e.data, e.dataHTTP = connection, server
	e.mu.Unlock()
	return nil
}

func (e *Endpoint) run() {
	defer e.Close()
	ticker := time.NewTicker(e.opts.RenewInterval)
	defer ticker.Stop()
	rebuilt := make(chan error, 1)
	var dataDone <-chan struct{}
	e.mu.Lock()
	dataDone = e.data.Streams.Done()
	e.mu.Unlock()
	for {
		select {
		case <-e.ctx.Done():
			return
		case <-e.control.Streams.Done():
			e.cancel(e.control.Streams.ClosedError(tunnel.ErrClosed))
			return
		case <-e.leases.Done():
			e.cancel(access.ErrRevoked)
			return
		case <-ticker.C:
			for _, id := range e.leases.ActiveConnections() {
				e.refresh(id)
			}
		case <-dataDone:
			dataDone = nil
			e.mu.Lock()
			server, data := e.dataHTTP, e.data
			e.mu.Unlock()
			server.Close()
			data.Close()
			go func() { rebuilt <- e.reconnectData() }()
		case err := <-rebuilt:
			if err != nil {
				e.cancel(err)
				return
			}
			e.mu.Lock()
			dataDone = e.data.Streams.Done()
			e.mu.Unlock()
			if e.opts.Handlers.Log != nil {
				e.opts.Handlers.Log("remote data tunnel reconnected")
			}
		}
	}
}

func (e *Endpoint) reconnectData() error {
	delay := 100 * time.Millisecond
	for {
		timer := time.NewTimer(delay)
		select {
		case <-timer.C:
		case <-e.ctx.Done():
			timer.Stop()
			return e.ctx.Err()
		case <-e.control.Streams.Done():
			timer.Stop()
			return e.control.Streams.ClosedError(tunnel.ErrClosed)
		}
		err := e.connectData()
		if err == nil {
			return nil
		}
		var failure *tunnel.Failure
		if errors.As(err, &failure) && failure.Code != "authorization_state_unavailable" {
			return err
		}
		if errors.Is(err, ErrCredentials) || errors.Is(err, ErrDisabled) || errors.Is(err, ErrStateChanged) || errors.Is(err, access.ErrRevoked) {
			return err
		}
		delay = min(delay*2, 5*time.Second)
	}
}

func (e *Endpoint) Close() {
	e.once.Do(func() {
		e.cancel(nil)
		if e.leases != nil {
			e.leases.Close()
		}
		e.mu.Lock()
		data, server := e.data, e.dataHTTP
		e.mu.Unlock()
		if e.control != nil {
			_ = e.control.Close()
		}
		if data != nil {
			_ = data.Close()
		}
		if e.controlHTTP != nil {
			e.controlHTTP.Close()
		}
		if server != nil {
			server.Close()
		}
		if e.client != nil {
			e.client.close()
		}
		close(e.done)
	})
}
