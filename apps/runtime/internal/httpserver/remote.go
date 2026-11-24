// [INPUT]: 依赖隧道 listener、签名断言、租约交换和获准的业务回调。
// [OUTPUT]: 提供独立远程 HTTP/ACP/终端服务；每次新访问先实时核验租约，监听退出时记录隧道分类。
// [POS]: 隧道到业务的传输入口；不接受本机 token，不根据 Origin 推断角色。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package httpserver

import (
	"context"
	"errors"
	"net"
	"net/http"
	"path"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/filegrant"
	"github.com/chaitin/MonkeyAI/runtime/internal/tunnel"
	"github.com/coder/websocket"
)

type RemoteOptions struct {
	Terminal        func(http.ResponseWriter, *http.Request, *access.Context)
	Features        Features
	Leases          *access.Manager
	FileAccess      filegrant.Provider
	Exchange        access.Exchange
	ACP             func(context.Context, *websocket.Conn, *access.Context)
	Files           func(http.ResponseWriter, *http.Request, *access.Context, string, string)
	Uploads         func(http.ResponseWriter, *http.Request, *access.Context)
	SessionRead     func(http.ResponseWriter, *http.Request, *access.Context)
	ConfigRead      func(http.ResponseWriter, *http.Request, *access.Context)
	InteractionRead func(http.ResponseWriter, *http.Request, *access.Context)
	ResourceWrite   func(http.ResponseWriter, *http.Request, *access.Context)
	Capability      func(http.ResponseWriter, *http.Request, *access.Context, string)
	Log             func(string)
}

type RemoteServer struct {
	cancel  context.CancelFunc
	server  *http.Server
	conns   sync.Map
	done    chan struct{}
	once    sync.Once
	closing atomic.Bool
}

func StartRemote(listener net.Listener, options RemoteOptions) (*RemoteServer, error) {
	if listener == nil || options.Leases == nil || options.Exchange == nil {
		return nil, access.ErrIdentity
	}
	lifetime, cancel := context.WithCancel(context.Background())
	s := &RemoteServer{done: make(chan struct{}), cancel: cancel}
	s.server = &http.Server{Handler: &remoteHandler{server: s, opts: options}, ReadHeaderTimeout: 10 * time.Second, MaxHeaderBytes: 32 * 1024, BaseContext: func(net.Listener) context.Context { return lifetime }}
	go func() {
		defer close(s.done)
		if err := s.server.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) && options.Log != nil {
			message := "remote HTTP listener closed"
			if streams, ok := listener.(*tunnel.Streams); ok {
				message += ": " + streams.ClosedError(err).Error()
			}
			options.Log(message)
		}
	}()
	return s, nil
}

// Close 只停止此通道；控制与数据共用租约，数据通道重建不能撤销 ACP。
func (s *RemoteServer) Close() {
	s.once.Do(func() {
		s.cancel()
		s.closing.Store(true)
		s.conns.Range(func(key, _ any) bool { _ = key.(*websocket.Conn).CloseNow(); return true })
		_ = s.server.Close()
		<-s.done
	})
}

type remoteHandler struct {
	server *RemoteServer
	opts   RemoteOptions
}

func (h *remoteHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Host != "device.internal" || path.Clean(r.URL.Path) != strings.TrimSuffix(r.URL.Path, "/") || strings.Contains(r.URL.Path, `\`) {
		remoteFailure(w, http.StatusBadRequest, "invalid_request")
		return
	}
	required := ""
	files := filesPath.FindStringSubmatch(r.URL.EscapedPath())
	capability := capPath.FindStringSubmatch(r.URL.Path)
	switch {
	case r.URL.Path == TerminalPath && r.Method == http.MethodGet && isUpgrade(r) && h.opts.Terminal != nil && h.opts.Features.Terminal:
		required = access.SessionControl
	case r.URL.Path == ACPPath && r.Method == http.MethodGet && isUpgrade(r) && h.opts.ACP != nil:
		required = access.SessionRead
	case r.URL.Path == "/read/session" && r.Method == http.MethodPost && h.opts.SessionRead != nil:
		required = access.SessionRead
	case r.URL.Path == "/read/config" && r.Method == http.MethodPost && h.opts.ConfigRead != nil:
		required = access.ResourcesManage
	case r.URL.Path == "/read/interaction" && r.Method == http.MethodPost && h.opts.InteractionRead != nil:
		required = access.SessionControl
	case r.URL.Path == "/write/resource" && r.Method == http.MethodPost && h.opts.ResourceWrite != nil:
		required = access.ResourcesManage
	case len(files) != 0 && (r.Method == http.MethodGet || r.Method == http.MethodHead) && h.opts.Files != nil:
		required = access.FilesRead
	case strings.HasPrefix(r.URL.Path, "/uploads/") && (r.Method == http.MethodPost || r.Method == http.MethodPut || r.Method == http.MethodHead || r.Method == http.MethodDelete) && h.opts.Uploads != nil:
		required = access.FilesWrite
	case len(capability) != 0 && (r.Method == http.MethodGet || r.Method == http.MethodPost || r.Method == http.MethodDelete) && h.opts.Capability != nil:
		required = access.SessionRead
	default:
		remoteFailure(w, http.StatusNotFound, "not_found")
		return
	}
	values := r.Header.Values(access.Header)
	if len(values) != 1 {
		remoteFailure(w, http.StatusUnauthorized, "invalid_access_message")
		return
	}
	ctx, stop := context.WithTimeout(r.Context(), 10*time.Second)
	authorized, err := h.opts.Leases.Authorize(ctx, values[0], required, h.opts.Exchange)
	stop()
	if err != nil {
		switch {
		case errors.Is(err, access.ErrFreshRequired):
			remoteFailure(w, http.StatusServiceUnavailable, "authorization_state_unavailable")
		case errors.Is(err, access.ErrPermission):
			remoteFailure(w, http.StatusForbidden, "permission_denied")
		case errors.Is(err, access.ErrLimit):
			remoteFailure(w, http.StatusTooManyRequests, "access_limit_reached")
		default:
			remoteFailure(w, http.StatusUnauthorized, "invalid_access_lease")
		}
		return
	}
	if !authorized.Allows(required) {
		remoteFailure(w, http.StatusForbidden, "permission_denied")
		return
	}
	ctx, release := authorized.Attach(r.Context())
	defer release()
	ctx = WithFeatures(ctx, h.opts.Features)
	if h.opts.FileAccess != nil {
		ctx = filegrant.WithProvider(ctx, h.opts.FileAccess)
	}

	r = r.Clone(ctx)
	// 内部断言和控制端凭据不能进入能力服务或文件内容回调。
	r.Header.Del("Authorization")
	for name := range r.Header {
		if strings.HasPrefix(strings.ToLower(name), "x-monkeyai-") {
			r.Header.Del(name)
		}
	}
	if r.URL.Path == ACPPath {
		ws, err := websocket.Accept(w, r, &websocket.AcceptOptions{Subprotocols: []string{ACPSubprotocol}, InsecureSkipVerify: true, CompressionMode: websocket.CompressionDisabled})
		if err != nil {
			return
		}
		ws.SetReadLimit(tunnel.FrameLimit)
		h.server.conns.Store(ws, struct{}{})
		defer func() { h.server.conns.Delete(ws); _ = ws.CloseNow() }()
		if h.server.closing.Load() {
			return
		}
		stopSocket := context.AfterFunc(ctx, func() { _ = ws.CloseNow() })
		defer stopSocket()
		h.opts.ACP(ctx, ws, authorized)
	} else if r.URL.Path == TerminalPath {
		h.opts.Terminal(w, r, authorized)
	} else if r.URL.Path == "/read/session" {
		h.opts.SessionRead(w, r, authorized)
	} else if r.URL.Path == "/read/config" {
		h.opts.ConfigRead(w, r, authorized)
	} else if r.URL.Path == "/read/interaction" {
		h.opts.InteractionRead(w, r, authorized)

	} else if r.URL.Path == "/write/resource" {
		h.opts.ResourceWrite(w, r, authorized)
	} else if len(files) != 0 {
		h.opts.Files(w, r, authorized, files[1], files[2])
	} else if len(capability) != 0 {
		h.opts.Capability(w, r, authorized, capability[1])
	} else {
		h.opts.Uploads(w, r, authorized)
	}
}

func remoteFailure(w http.ResponseWriter, status int, code string) {
	reply(w, status, map[string]any{"error": map[string]string{"code": code}})
}
