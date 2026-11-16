// [INPUT]: 依赖测试连接票据、访问签名、设备代次和已确认的隧道流。
// [OUTPUT]: 提供携带签名断言的白名单 HTTP、SSE 与 WebSocket 流式转发。
// [POS]: 测试中转的数据路径；目标由服务端票据决定，不接受任意上游地址。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package relayfixture

import (
	"context"
	"crypto/sha256"
	"errors"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"path"
	"strings"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/tunnel"
)

func (s *Server) proxy(w http.ResponseWriter, r *http.Request) {
	parts := strings.SplitN(strings.TrimPrefix(r.URL.Path, "/api/v1/endpoints/"), "/proxy/", 2)
	if len(parts) != 2 || !tunnel.ValidUUID(parts[0]) {
		reject(w, 404, "not_found")
		return
	}
	targetPath := "/" + parts[1]
	if path.Clean(targetPath) != strings.TrimSuffix(targetPath, "/") || strings.Contains(targetPath, `\`) {
		reject(w, 400, "invalid_request")
		return
	}
	control := targetPath == "/acp"
	terminal := targetPath == "/terminal"
	required := "files:read"
	if control || targetPath == "/read/session" {
		required = "session:read"
	} else if targetPath == "/read/config" || targetPath == "/write/resource" {
		required = access.ResourcesManage
	} else if targetPath == "/read/interaction" || terminal {
		required = access.SessionControl
	} else if strings.HasPrefix(targetPath, "/uploads/") {
		required = "files:write"
	} else if !strings.HasPrefix(targetPath, "/files/") && !strings.HasPrefix(targetPath, "/cap/") {
		reject(w, 404, "not_found")
		return
	}
	if terminal && (r.Method != http.MethodGet || !strings.EqualFold(r.Header.Get("Upgrade"), "websocket")) {
		reject(w, 400, "invalid_request")
		return
	}
	if terminal {
		offered := false
		for _, value := range strings.Split(r.Header.Get("Sec-WebSocket-Protocol"), ",") {
			if strings.TrimSpace(value) == "monkeyai.terminal.v1" {
				offered = true
			}
		}
		query, err := url.ParseQuery(r.URL.RawQuery)
		if !offered || err != nil || len(query) > 0 && (len(query) != 1 || len(query["reattach"]) != 1 || query.Get("reattach") != "1") {
			reject(w, 400, "invalid_request")
			return
		}
	}
	value := bearer(r)
	if value == "" && strings.EqualFold(r.Header.Get("Upgrade"), "websocket") {
		for _, p := range strings.Split(r.Header.Get("Sec-WebSocket-Protocol"), ",") {
			p = strings.TrimSpace(p)
			if strings.HasPrefix(p, "monkeyai.token.") {
				value = strings.TrimPrefix(p, "monkeyai.token.")
			}
		}
	}
	s.mu.Lock()
	ticket := s.tickets[sha256.Sum256([]byte(value))]
	if s.unavailable {
		s.mu.Unlock()
		reject(w, 503, "authorization_state_unavailable")
		return
	}
	if ticket == nil || ticket.connection.revoked || !time.Now().Before(ticket.until) || !time.Now().Before(ticket.connection.expires) || ticket.connection.machine != parts[0] {
		s.mu.Unlock()
		reject(w, 401, "connection_expired")
		return
	}
	connectionState := ticket.connection
	d := s.devices[key(connectionState.owner, connectionState.machine)]
	if d == nil || d.revoked || connectionState.grantVersion != d.version {
		s.mu.Unlock()
		reject(w, 403, "device_revoked")
		return
	}
	if !has(connectionState.scopes, required) {
		s.mu.Unlock()
		reject(w, 403, "permission_denied")
		return
	}
	streams := d.data
	if control || s.dataOnControl {
		streams = d.control
	}
	auth := s.authority(connectionState, d.epoch)
	connectionContext := connectionState.ctx
	assertion, err := access.Sign(access.Assertion{Type: access.AssertionType, Issuer: s.base, Audience: access.Audience, KeyID: signingKeyID, Auth: auth, ExpiresAt: ticket.until.UTC().Format(time.RFC3339Nano)}, s.signingKey)
	s.mu.Unlock()
	if err != nil {
		reject(w, 503, "authorization_state_unavailable")
		return
	}
	s.forward(w, r, targetPath, streams, connectionContext, auth, assertion)
}

// forward 共用流转发；凭据和 Cookie 不进入执行设备，执行设备不能设置控制面的 Cookie。
func (s *Server) forward(w http.ResponseWriter, r *http.Request, targetPath string, streams *tunnel.Streams, connectionContext context.Context, auth access.Authority, assertion string) {
	if !open(streams) {
		reject(w, 503, "device_offline")
		return
	}
	// 票据到期会终止已建立传输；测试控制的设备撤销关闭对应底层隧道。
	ctx, cancel := context.WithCancel(r.Context())
	stop := context.AfterFunc(connectionContext, cancel)
	defer stop()
	defer cancel()
	headerTimeout := 30 * time.Second
	// 只读正文可能先准备缓存；不能用普通代理的三十秒头部等待截短其查询预算。
	if targetPath == "/read/config" || targetPath == "/read/session" || targetPath == "/read/interaction" {
		headerTimeout = 150 * time.Second
	}
	if targetPath == "/write/resource" {
		headerTimeout = 225 * time.Second
	}
	transport := &http.Transport{Proxy: nil, DisableKeepAlives: true, ResponseHeaderTimeout: headerTimeout, DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		if targetPath == "/terminal" {
			return streams.OpenTerminal(ctx, r.URL.Query().Get("reattach") == "1")
		}
		return streams.Open(ctx)
	}}
	defer transport.CloseIdleConnections()
	proxy := &httputil.ReverseProxy{Transport: transport, FlushInterval: -1, Rewrite: func(p *httputil.ProxyRequest) {
		p.SetURL(&url.URL{Scheme: "http", Host: "device.internal"})
		p.Out.URL.Path = targetPath
		p.Out.URL.RawPath = ""
		p.Out.Host = "device.internal"
		p.Out.Header.Del("Authorization")
		p.Out.Header.Del("Cookie")
		for name := range p.Out.Header {
			if strings.HasPrefix(strings.ToLower(name), "x-monkeyai-") {
				p.Out.Header.Del(name)
			}
		}
		// 此上下文仅供替身 peer 检查路由，生产执行入口不能据此授予权限。
		p.Out.Header.Set("X-MonkeyAI-Fixture-Owner", auth.OwnerID)
		p.Out.Header.Set("X-MonkeyAI-Fixture-Device", auth.MachineID)
		p.Out.Header.Set("X-MonkeyAI-Fixture-Connection", auth.ConnectionID)
		p.Out.Header.Set("X-MonkeyAI-Fixture-Epoch", formatEpoch(auth.Epoch))
		p.Out.Header.Set(access.Header, assertion)
		protocol := "monkeyai.v1"
		if targetPath == "/terminal" {
			protocol = "monkeyai.terminal.v1"
		}
		p.Out.Header.Set("Sec-WebSocket-Protocol", protocol)
	}, ModifyResponse: func(response *http.Response) error { response.Header.Del("Set-Cookie"); return nil }, ErrorHandler: func(w http.ResponseWriter, _ *http.Request, err error) {
		if errors.Is(err, tunnel.ErrStreamLimit) {
			reject(w, http.StatusTooManyRequests, "terminal_limit_reached")
		} else {
			reject(w, 503, "device_offline")
		}
	}}
	proxy.ServeHTTP(w, r.WithContext(ctx))
}
