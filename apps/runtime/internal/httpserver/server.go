// [INPUT]: 依赖宿主 token、Origin 白名单和业务连接回调。
// [OUTPUT]: 提供回环 HTTP、独立交付与知识库凭据入口、ACP 与独立终端 WebSocket 的鉴权、路由及截图诊断，允许有界设计二进制上传的预检头。
// [POS]: 本机传输边界；在业务请求前检查 Host、Origin 和凭据。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
// Package httpserver 是 runtime 的本机 HTTP 面（docs/RUNTIME-ARCHITECTURE.md 第 3 节）：
// /acp、/cap/<server>/mcp、/knowledge/mcp、/files/<grant>/<path>、/health。只监听 127.0.0.1，端口由系统分配，token 由宿主给。
// 每个请求先过三道检查：Host 必须是 127.0.0.1:<port>（挡 DNS rebinding）；带 Origin 的必须在白名单里（挡网页跨站请求），
// 没有 Origin 的是本机的非浏览器客户端；token 在 HTTP 请求里放 Authorization: Bearer，在 WebSocket 握手里放子协议。
// 页面的 fetch 是跨源请求：白名单来源拿到 CORS 头；预检请求不带 token，只过前两道检查。
// /files 的授权是路径里的签名，不要主 token。
// /knowledge/mcp 使用知识库网关签发的会话范围凭据，不接受主 token。
package httpserver

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptrace"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
)

const (
	ACPPath            = "/acp"
	ACPSubprotocol     = "monkeyai.v1"
	TokenSubprotocol   = "monkeyai.token."
	defaultMaxFrame    = 256 * 1024 * 1024
	corsAllowHeaders   = "authorization, content-type, accept, mcp-session-id, mcp-protocol-version, last-event-id, x-monkeyai-session-id, x-monkeyai-upload-id, x-monkeyai-upload-offset"
	corsExposeHeaders  = "mcp-session-id, mcp-protocol-version, www-authenticate"
	shutdownGraceLimit = 2 * time.Second
)

// designPathPrefix 是设计资源桥接的固定前缀；具体路径由业务层再白名单校验。
const designPathPrefix = "/design-resources/"

var (
	previewClientID = regexp.MustCompile(`^[0-9a-f]{32}$`)
	capPath         = regexp.MustCompile(`^/cap/([^/]+)/mcp$`)
	filesPath       = regexp.MustCompile(`^/files/([^/]+)/(.+)$`)
)

// Options 配置本机 HTTP 面。
type Options struct {
	// Knowledge 独立核对会话范围凭据，不使用宿主总 token。
	Knowledge http.Handler
	Terminal  func(http.ResponseWriter, *http.Request)
	// Origins 是放行的页面来源，如 app://monkeyai
	Origins []string
	// Token 是宿主给的本机连接 token（base64url 的 32 字节）
	Token string
	// ACP 接手通过检查的 /acp 连接；page 为真表示握手带了 Origin，即页面来的连接（能力进程与 main 不带 Origin）
	ACP func(conn *websocket.Conn, page bool)
	// Capability 给出 /cap/<server>/mcp 的转发目标；没有注册这个服务时返回 nil
	Capability func(server string) http.Handler
	// Files 处理 /files/<grant>/<path>；签名在 grant 里
	Files func(w http.ResponseWriter, r *http.Request, grant, path string)
	// DesignResources 处理 /design-resources/*：只代理 catalog JSON/ZIP，token 由它自己注入
	DesignResources func(w http.ResponseWriter, r *http.Request)
	Log             func(line string)
	// MaxFrameBytes 是单帧上限；默认 256 MiB，要盖住经 ACP 以 data URL 回传的最大画布预览截图
	MaxFrameBytes int64
}

// Server 是正在监听的本机 HTTP 面。
type Server struct {
	scope           atomic.Pointer[desktopScope]
	cancel          context.CancelFunc
	Port            int
	server          *http.Server
	listener        net.Listener
	conns           sync.Map // *websocket.Conn → struct{}
	previewRequests atomic.Uint64
	closing         sync.Once
	done            chan struct{}
}

type desktopScope struct {
	token  string
	ctx    context.Context
	cancel context.CancelFunc
}

type localConnKey struct{}

// Keep the internal knowledge gateway alive, but invalidate the old window's bearer,
// in-flight HTTP requests, terminals and already authenticated ACP sockets.
func (s *Server) SetDesktopToken(token string) {
	ctx, cancel := context.WithCancel(context.Background())
	next := &desktopScope{token, ctx, cancel}
	old := s.scope.Swap(next)
	if old != nil {
		old.cancel()
		s.conns.Range(func(key, value any) bool {
			if value == old {
				_ = key.(*websocket.Conn).CloseNow()
			}
			return true
		})
	}
}

// Start 开始监听；起不来就是 runtime 启动失败。
func Start(opts Options) (*Server, error) {
	if opts.Token == "" {
		return nil, errors.New("httpserver: token required")
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	port := listener.Addr().(*net.TCPAddr).Port
	lifetime, cancel := context.WithCancel(context.Background())
	s := &Server{Port: port, listener: listener, done: make(chan struct{}), cancel: cancel}
	s.SetDesktopToken(opts.Token)
	h := &handler{opts: opts, host: "127.0.0.1:" + strconv.Itoa(port), server: s}
	if h.opts.MaxFrameBytes <= 0 {
		h.opts.MaxFrameBytes = defaultMaxFrame
	}
	h.origins = map[string]struct{}{}
	for _, origin := range opts.Origins {
		h.origins[origin] = struct{}{}
	}
	s.server = &http.Server{Handler: h, ReadHeaderTimeout: 30 * time.Second,
		BaseContext: func(net.Listener) context.Context { return lifetime },
		ConnContext: func(ctx context.Context, c net.Conn) context.Context {
			return context.WithValue(ctx, localConnKey{}, c)
		},
	}
	go func() {
		defer close(s.done)
		if err := s.server.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) && opts.Log != nil {
			opts.Log("http server error: " + err.Error())
		}
	}()
	return s, nil
}

// Close 停止接受连接并立即断开已有连接：不做关闭握手（Close 会等对端的关闭帧，不回应的对端每条要等 5 秒，
// 串起来就吃光了 9 秒的退出预算，会话落盘与引擎收尾就来不及做）。页面与能力进程把断开当作重连信号，不需要握手。
func (s *Server) Close() {
	s.closing.Do(func() {
		s.scope.Load().cancel()
		s.cancel()
		s.conns.Range(func(key, _ any) bool {
			_ = key.(*websocket.Conn).CloseNow()
			return true
		})
		ctx, cancel := context.WithTimeout(context.Background(), shutdownGraceLimit)
		defer cancel()
		if err := s.server.Shutdown(ctx); err != nil {
			_ = s.server.Close()
		}
		<-s.done
	})
}

type handler struct {
	scope   *desktopScope
	opts    Options
	host    string
	origins map[string]struct{}
	server  *Server
}

// screen 是 Host 与 Origin 两道检查；通过返回 0，否则返回状态码。
func (h *handler) screen(r *http.Request) int {
	if r.Host != h.host {
		return http.StatusForbidden
	}
	origin := r.Header.Values("Origin")
	if len(origin) == 0 {
		return 0
	}
	if _, ok := h.origins[origin[0]]; ok {
		return 0
	}
	return http.StatusForbidden
}

func (h *handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	gen := h.server.scope.Load()
	if r.URL.Path != "/knowledge/mcp" || r.Header.Get("Origin") != "" {
		if gen.token == "" {
			reply(w, http.StatusUnauthorized, nil)
			return
		}
		ctx, cancel := context.WithCancel(r.Context())
		c, _ := ctx.Value(localConnKey{}).(net.Conn)
		stop := context.AfterFunc(gen.ctx, func() {
			cancel()
			// ServeContent 和反向代理可能正阻塞在一次写入；取消上下文不足以停止传输。
			if c != nil {
				_ = c.Close()
			}
		})
		defer func() { stop(); cancel() }()
		r = r.WithContext(ctx)
	}
	local := *h
	local.scope = gen
	local.opts.Token = gen.token
	local.serveScoped(w, r)
}

func (h *handler) serveScoped(w http.ResponseWriter, r *http.Request) {
	if isUpgrade(r) {
		h.upgrade(w, r)
		return
	}
	if status := h.screen(r); status != 0 {
		reply(w, status, nil)
		return
	}
	if origin := r.Header.Get("Origin"); origin != "" {
		w.Header().Set("Access-Control-Allow-Origin", origin)
		w.Header().Set("Access-Control-Expose-Headers", corsExposeHeaders)
		w.Header().Set("Vary", "Origin")
	}
	if r.Method == http.MethodOptions {
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", corsAllowHeaders)
		w.Header().Set("Access-Control-Max-Age", "600")
		w.WriteHeader(http.StatusNoContent)
		return
	}
	path := r.URL.Path
	if path == "/knowledge/mcp" && h.opts.Knowledge != nil {
		h.opts.Knowledge.ServeHTTP(w, r)
		return
	}
	// /files 的路径按原样（仍带百分号编码）交给处理器，由它解码一次；r.URL.Path 已经解码过，再解一遍会把 100%.svg 这类名字弄坏
	if match := filesPath.FindStringSubmatch(r.URL.EscapedPath()); match != nil && h.opts.Files != nil {
		h.opts.Files(w, r, match[1], match[2])
		return
	}
	if !h.tokenMatches(bearer(r.Header.Get("Authorization"))) {
		reply(w, http.StatusUnauthorized, nil)
		return
	}
	if r.Method == http.MethodGet && path == "/health" {
		reply(w, http.StatusOK, map[string]any{"status": "ok"})
		return
	}
	if strings.HasPrefix(path, designPathPrefix) && h.opts.DesignResources != nil {
		h.opts.DesignResources(w, r)
		return
	}
	if match := capPath.FindStringSubmatch(path); match != nil {
		name, err := url.PathUnescape(match[1])
		if err != nil {
			reply(w, http.StatusNotFound, nil)
			return
		}
		if name == "monkeyai-render" && h.opts.Log != nil {
			started := time.Now()
			id := h.server.previewRequests.Add(1)
			clientID := r.Header.Get("X-MonkeyAI-Preview-Client-ID")
			if !previewClientID.MatchString(clientID) {
				clientID = "unknown"
			}
			log := func(stage string, failed bool) {
				h.opts.Log(fmt.Sprintf("[preview-proxy] http_id=%d client_id=%s method=%s stage=%s failed=%t elapsed_ms=%d", id, clientID, r.Method, stage, failed, time.Since(started).Milliseconds()))
			}
			log("received", false)
			r = r.WithContext(context.WithValue(r.Context(), previewProxyLogKey{}, log))
			defer func() { log("returned", r.Context().Err() != nil) }()
			r = r.WithContext(httptrace.WithClientTrace(r.Context(), &httptrace.ClientTrace{
				ConnectStart:         func(_, _ string) { log("upstream-dial", false) },
				ConnectDone:          func(_, _ string, err error) { log("upstream-dial-done", err != nil) },
				GotConn:              func(httptrace.GotConnInfo) { log("upstream-connected", false) },
				WroteRequest:         func(info httptrace.WroteRequestInfo) { log("upstream-request-written", info.Err != nil) },
				GotFirstResponseByte: func() { log("upstream-response-started", false) },
			}))
		}
		if h.opts.Capability != nil {
			if target := h.opts.Capability(name); target != nil {
				target.ServeHTTP(w, r)
				return
			}
		}
		if log, ok := r.Context().Value(previewProxyLogKey{}).(func(string, bool)); ok {
			log("target-unavailable", true)
		}
		reply(w, http.StatusNotFound, nil)
		return
	}
	reply(w, http.StatusNotFound, nil)
}

func (h *handler) upgrade(w http.ResponseWriter, r *http.Request) {
	status := h.screen(r)
	protocol := ACPSubprotocol
	if r.URL.Path == TerminalPath {
		protocol = TerminalSubprotocol
	}
	if status == 0 && !h.subprotocolToken(r, protocol) {
		status = http.StatusUnauthorized
	}
	if status == 0 && r.URL.Path != ACPPath && (r.URL.Path != TerminalPath || h.opts.Terminal == nil) {
		status = http.StatusNotFound
	}
	if status != 0 {
		// 拒绝握手：写完状态就关，与 ws 的 abortHandshake 一致
		w.Header().Set("Connection", "close")
		w.Header().Set("Content-Length", "0")
		w.WriteHeader(status)
		return
	}
	if r.URL.Path == TerminalPath {
		h.opts.Terminal(w, r)
		return
	}
	// 来源已经查过；子协议里带着 token，服务端只回选协议名，token 不会出现在响应里
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{Subprotocols: []string{ACPSubprotocol}, InsecureSkipVerify: true, CompressionMode: websocket.CompressionDisabled})
	if err != nil {
		if h.opts.Log != nil {
			h.opts.Log("acp upgrade failed: " + err.Error())
		}
		return
	}
	conn.SetReadLimit(h.opts.MaxFrameBytes)
	h.server.conns.Store(conn, h.scope)
	if h.scope.ctx.Err() != nil {
		h.server.Forget(conn)
		_ = conn.CloseNow()
		return
	}
	if h.opts.ACP != nil {
		h.opts.ACP(conn, r.Header.Get("Origin") != "")
	}
}

// Forget 在连接结束后把它从关停名单里去掉。
func (s *Server) Forget(conn *websocket.Conn) { s.conns.Delete(conn) }

func (h *handler) subprotocolToken(r *http.Request, protocol string) bool {
	var offered []string
	for _, header := range r.Header.Values("Sec-WebSocket-Protocol") {
		for _, value := range strings.Split(header, ",") {
			offered = append(offered, strings.TrimSpace(value))
		}
	}
	hasProtocol := false
	presented := ""
	for _, value := range offered {
		if value == protocol {
			hasProtocol = true
		}
		if presented == "" && strings.HasPrefix(value, TokenSubprotocol) {
			presented = strings.TrimPrefix(value, TokenSubprotocol)
		}
	}
	return hasProtocol && presented != "" && h.tokenMatches(presented)
}

// tokenMatches 是常量时间比较；token 长度固定且公开。
func (h *handler) tokenMatches(value string) bool {
	if value == "" {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(value), []byte(h.opts.Token)) == 1
}

func bearer(header string) string {
	if len(header) < 7 || !strings.EqualFold(header[:7], "bearer ") {
		return ""
	}
	value := strings.TrimSpace(header[7:])
	if value == "" || strings.ContainsAny(value, " \t") {
		return ""
	}
	return value
}

func isUpgrade(r *http.Request) bool {
	return strings.EqualFold(r.Header.Get("Upgrade"), "websocket") && strings.Contains(strings.ToLower(r.Header.Get("Connection")), "upgrade")
}

var errorBodies = map[int]string{http.StatusUnauthorized: "unauthorized", http.StatusForbidden: "forbidden", http.StatusNotFound: "not_found"}

func reply(w http.ResponseWriter, status int, body any) {
	if body == nil {
		body = map[string]any{"error": errorBodies[status]}
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	if status == http.StatusUnauthorized {
		w.Header().Set("WWW-Authenticate", "Bearer")
	}
	data, _ := json.Marshal(body)
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	w.WriteHeader(status)
	_, _ = w.Write(data)
}

// WebSocketTransport 把一条 WebSocket 连接当作一帧一条消息的传输层；二进制帧忽略。
type WebSocketTransport struct {
	Conn *websocket.Conn
}

func (t *WebSocketTransport) Read(ctx context.Context) ([]byte, error) {
	for {
		typ, data, err := t.Conn.Read(ctx)
		if err != nil {
			return nil, err
		}
		if typ == websocket.MessageText {
			return data, nil
		}
	}
}

func (t *WebSocketTransport) Write(ctx context.Context, data []byte) error {
	return t.Conn.Write(ctx, websocket.MessageText, data)
}

func (t *WebSocketTransport) Close() error {
	return t.Conn.Close(websocket.StatusNormalClosure, "")
}
