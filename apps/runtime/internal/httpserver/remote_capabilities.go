// [INPUT]: 依赖已验证访问上下文、只读能力查询与流式 HTTP 代理。
// [OUTPUT]: 提供远程 MCP 请求、会话绑定和 SSE 转发。
// [POS]: 远程界面到目标能力的边界；会话标识绑定访问连接，提供方变更取消旧流。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package httpserver

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/google/uuid"
)

const remoteMCPBodyLimit = 1 << 20
const remoteMCPSessionLimit = 64
const remoteMCPSessionTTL = 30 * time.Minute

type RemoteCapabilityTarget struct {
	CapabilityTarget
	Key           string
	Tools         []string
	SessionExists func(string) bool
}
type remoteMCPSession struct {
	alias, upstream, owner, server, provider string
	used                                     time.Time
	active                                   int
}
type remoteMCPRequest struct {
	server, provider string
	cancel           context.CancelFunc
}

type RemoteCapabilities struct {
	mu       sync.Mutex
	lookup   func(string) *RemoteCapabilityTarget
	sessions map[string]*remoteMCPSession
	active   map[*remoteMCPRequest]bool
	posts    chan struct{}
}

func NewRemoteCapabilities(lookup func(string) *RemoteCapabilityTarget) *RemoteCapabilities {
	return &RemoteCapabilities{lookup: lookup, sessions: map[string]*remoteMCPSession{}, active: map[*remoteMCPRequest]bool{}, posts: make(chan struct{}, 8)}
}

func mcpOwner(auth *access.Context) string {
	a := auth.Authority()
	key, _ := a.Identity().Key()
	return key + "\x00" + a.ConnectionID + "\x00" + a.ClientGrantID
}

// 空闲会话可由客户端重新初始化；不能因多次断网耗尽整个进程的会话预算。
func (g *RemoteCapabilities) makeRoomLocked() bool {
	if len(g.sessions) < remoteMCPSessionLimit {
		return true
	}
	var oldest *remoteMCPSession
	for _, entry := range g.sessions {
		if entry.active == 0 && (oldest == nil || entry.used.Before(oldest.used)) {
			oldest = entry
		}
	}
	if oldest == nil {
		return false
	}
	delete(g.sessions, oldest.alias)
	return true
}

// Refresh 在能力登记变化后调用；授权撤销另由请求的访问 context 取消。
func (g *RemoteCapabilities) Refresh() {
	g.mu.Lock()
	var cancel []context.CancelFunc
	for call := range g.active {
		target := g.lookup(call.server)
		if target == nil || target.Key != call.provider {
			cancel = append(cancel, call.cancel)
		}
	}
	for id, entry := range g.sessions {
		target := g.lookup(entry.server)
		if target == nil || target.Key != entry.provider {
			delete(g.sessions, id)
		}
	}
	g.mu.Unlock()
	for _, stop := range cancel {
		stop()
	}
}

func (g *RemoteCapabilities) Serve(w http.ResponseWriter, r *http.Request, auth *access.Context, server string) {
	if auth == nil || !auth.Allows(access.SessionRead) || !auth.Allows(access.FilesRead) {
		remoteFailure(w, http.StatusForbidden, "permission_denied")
		return
	}
	target := g.lookup(server)
	if target == nil {
		remoteFailure(w, http.StatusForbidden, "remote_host_unsupported")
		return
	}
	if r.URL.RawQuery != "" || len(r.Header.Values("Mcp-Session-Id")) > 1 || len(r.Header.Get("Mcp-Session-Id")) > 128 {
		remoteFailure(w, http.StatusBadRequest, "invalid_request")
		return
	}
	if r.Method != http.MethodPost && r.Method != http.MethodGet && r.Method != http.MethodDelete {
		remoteFailure(w, http.StatusMethodNotAllowed, "invalid_request")
		return
	}
	ctx, release := auth.Attach(r.Context())
	defer release()
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	r = r.Clone(ctx)
	call := &remoteMCPRequest{server: server, provider: target.Key, cancel: cancel}
	owner, alias := mcpOwner(auth), r.Header.Get("Mcp-Session-Id")
	var binding *remoteMCPSession
	initializing := false
	g.mu.Lock()
	for key, entry := range g.sessions {
		if entry.active == 0 && time.Since(entry.used) > remoteMCPSessionTTL {
			delete(g.sessions, key)
		}
	}
	if alias != "" {
		binding = g.sessions[alias]
		if binding == nil || binding.owner != owner || binding.server != server || binding.provider != target.Key {
			g.mu.Unlock()
			remoteFailure(w, http.StatusNotFound, "mcp_session_not_found")
			return
		}
		binding.active++
		binding.used = time.Now()
		r.Header.Set("Mcp-Session-Id", binding.upstream)
	}
	g.active[call] = true
	g.mu.Unlock()
	defer func() {
		g.mu.Lock()
		delete(g.active, call)
		if binding != nil {
			binding.active--
			binding.used = time.Now()
		}
		g.mu.Unlock()
	}()
	// 与登记更新交错时，旧请求也不能越过最后一次提供方核对。
	if current := g.lookup(server); current == nil || current.Key != target.Key {
		remoteFailure(w, http.StatusServiceUnavailable, "capability_unavailable")
		return
	}
	if r.Method == http.MethodPost {
		select {
		case g.posts <- struct{}{}:
			defer func() { <-g.posts }()
		default:
			remoteFailure(w, http.StatusTooManyRequests, "capability_busy")
			return
		}
		controller := http.NewResponseController(w)
		_ = controller.SetReadDeadline(time.Now().Add(30 * time.Second))
		data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, remoteMCPBodyLimit))
		_ = r.Body.Close()
		_ = controller.SetReadDeadline(time.Time{})
		if err != nil {
			var tooLarge *http.MaxBytesError
			if errors.As(err, &tooLarge) {
				remoteFailure(w, http.StatusRequestEntityTooLarge, "message_too_large")
			} else {
				remoteFailure(w, http.StatusBadRequest, "invalid_request")
			}
			return
		}
		method, allowed := remoteMCPMessage(data, target, binding != nil)
		if !allowed {
			remoteFailure(w, http.StatusForbidden, "permission_denied")
			return
		}
		if method == "initialize" {
			initializing = true
			g.mu.Lock()
			room := g.makeRoomLocked()
			g.mu.Unlock()
			if !room {
				remoteFailure(w, http.StatusTooManyRequests, "capability_busy")
				return
			}
		}
		r.Body = io.NopCloser(bytes.NewReader(data))
		r.ContentLength = int64(len(data))
	}
	forward := target.CapabilityTarget
	forward.Headers = maps.Clone(forward.Headers)
	for name := range forward.Headers {
		switch strings.ToLower(name) {
		case "mcp-session-id", "mcp-protocol-version", "last-event-id":
			delete(forward.Headers, name)
		}
	}
	proxyCapability(forward, func(response *http.Response) error {
		if response.StatusCode >= 300 && response.StatusCode < 400 {
			return errors.New("capability_redirect_rejected")
		}
		if current := g.lookup(server); current == nil || current.Key != target.Key || ctx.Err() != nil {
			return errors.New("capability_changed")
		}
		upstream := response.Header.Get("Mcp-Session-Id")
		if upstream != "" {
			if !mcpSessionID(upstream) {
				return errors.New("invalid_mcp_session")
			}
			g.mu.Lock()
			if binding == nil {
				if !initializing || response.StatusCode < 200 || response.StatusCode >= 300 {
					g.mu.Unlock()
					return errors.New("invalid_mcp_initialization")
				}
				if !g.makeRoomLocked() {
					g.mu.Unlock()
					return errors.New("mcp_session_limit")
				}
				for _, existing := range g.sessions {
					if existing.provider == target.Key && existing.upstream == upstream {
						g.mu.Unlock()
						return errors.New("mcp_session_collision")
					}
				}
				binding = &remoteMCPSession{alias: uuid.NewString(), upstream: upstream, owner: owner, server: server, provider: target.Key, used: time.Now(), active: 1}
				g.sessions[binding.alias] = binding
			} else if binding.upstream != upstream {
				g.mu.Unlock()
				return errors.New("mcp_session_changed")
			}
			response.Header.Set("Mcp-Session-Id", binding.alias)
			g.mu.Unlock()
		}
		if binding != nil && ((r.Method == http.MethodDelete && response.StatusCode >= 200 && response.StatusCode < 300) || response.StatusCode == http.StatusNotFound) {
			g.mu.Lock()
			delete(g.sessions, binding.alias)
			g.mu.Unlock()
		}
		for name := range response.Header {
			switch strings.ToLower(name) {
			case "content-type", "content-length", "content-encoding", "cache-control", "mcp-session-id", "mcp-protocol-version", "retry-after":
			default:
				response.Header.Del(name)
			}
		}
		response.Header.Set("Cache-Control", "no-store")
		return nil
	}).ServeHTTP(w, r)
}

func mcpSessionID(id string) bool {
	if len(id) == 0 || len(id) > 256 {
		return false
	}
	for _, value := range id {
		if value < 0x21 || value > 0x7e {
			return false
		}
	}
	return true
}

func remoteMCPMessage(data []byte, target *RemoteCapabilityTarget, bound bool) (string, bool) {
	// map 保留字段大小写，与提供方 JSON.parse 一致；不能让 Method 覆盖 method 的权限判断。
	var message map[string]json.RawMessage
	if json.Unmarshal(data, &message) != nil {
		return "", false
	}
	str := func(raw json.RawMessage) string { var value string; _ = json.Unmarshal(raw, &value); return value }
	if str(message["jsonrpc"]) != "2.0" {
		return "", false
	}
	method := str(message["method"])
	id := message["id"]
	switch method {
	case "initialize":
		return method, !bound && len(id) > 0 && string(id) != "null"
	case "ping", "tools/list", "notifications/initialized", "notifications/cancelled":
		return method, true
	case "tools/call":
		var params, arguments map[string]json.RawMessage
		if json.Unmarshal(message["params"], &params) != nil || json.Unmarshal(params["arguments"], &arguments) != nil {
			return method, false
		}
		sessionID := str(arguments["session_id"])
		return method, sessionID != "" && slices.Contains(target.Tools, str(params["name"])) && target.SessionExists != nil && target.SessionExists(sessionID)
	case "":
		return method, bound && message["method"] == nil && len(id) > 0 && (len(message["result"]) > 0 || len(message["error"]) > 0)
	default:
		return method, false
	}
}
