// [INPUT]: 依赖已验证访问上下文、逐工具能力策略与流式 HTTP 代理。
// [OUTPUT]: 提供持久 MCP 命令分流、获准读取/临时请求、会话绑定、可信观察者及有界 POST 响应和 SSE 转发。
// [POS]: 远程界面到目标能力的边界；会话标识绑定完整授权代次，提供方变更取消旧流。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package httpserver

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/capability"
	"github.com/google/uuid"
)

const remoteMCPBodyLimit = 1 << 20
const RemoteMCPOperationLimit = 20 << 20
const remoteMCPSnapshotLimit = 64 << 20
const remoteMCPSessionLimit = 64
const remoteMCPSessionTTL = 30 * time.Minute

type RemoteCapabilityTarget struct {
	CapabilityTarget
	Policy        *capability.RemotePolicy
	Key           string
	Tools         []string
	SessionExists func(string) bool
	Operation     func(http.ResponseWriter, *http.Request, *access.Context)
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
	// 权限收窄后不能复用已经观察过画布的 MCP 会话；普通票据续期不改变 Authority。
	key, _ := json.Marshal(auth.Authority())
	return string(key)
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
	if auth == nil || !auth.Allows(access.SessionRead) {
		remoteFailure(w, http.StatusForbidden, "permission_denied")
		return
	}
	target := g.lookup(server)
	if target == nil {
		remoteFailure(w, http.StatusForbidden, "remote_host_unsupported")
		return
	}
	if target.Policy == nil && !auth.Allows(access.FilesRead) {
		remoteFailure(w, http.StatusForbidden, "permission_denied")
		return
	}
	if r.Method == http.MethodPost && strings.Split(r.Header.Get("Content-Type"), ";")[0] == "application/octet-stream" {
		remoteFailure(w, http.StatusForbidden, "permission_denied")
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
		limit := int64(remoteMCPBodyLimit)
		if target.Operation != nil && target.Policy != nil {
			limit = RemoteMCPOperationLimit
		}
		data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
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
		if target.Operation != nil && IsCapabilityOperation(data, target.Policy) {
			r.Body = io.NopCloser(bytes.NewReader(data))
			r.ContentLength = int64(len(data))
			target.Operation(w, r, auth)
			return
		}
		if len(data) > remoteMCPBodyLimit {
			remoteFailure(w, http.StatusRequestEntityTooLarge, "message_too_large")
			return
		}
		method, allowed := remoteMCPMessage(data, target, binding != nil, auth)
		if !allowed {
			remoteFailure(w, http.StatusForbidden, "permission_denied")
			return
		}
		if method == "tools/list" && target.Policy != nil {
			var request map[string]json.RawMessage
			_ = json.Unmarshal(data, &request)
			list := []any{}
			for _, name := range target.Tools {
				policy, ok := target.Policy.Tools[name]
				if ok && policy.Mode != "operation" && remotePolicyAllows(auth, policy) {
					list = append(list, map[string]any{"name": name, "inputSchema": map[string]any{"type": "object"}})
				}
			}
			reply(w, http.StatusOK, map[string]any{"jsonrpc": "2.0", "id": request["id"], "result": map[string]any{"tools": list}})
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
	if target.Policy != nil {
		if forward.Headers == nil {
			forward.Headers = map[string]string{}
		}
		forward.Headers["X-MonkeyAI-Remote"] = "1"
		forward.Headers["X-MonkeyAI-Observer"] = CapabilityObserver(auth)
	}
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
		if r.Method == http.MethodPost {
			if response.ContentLength > remoteMCPSnapshotLimit {
				return errors.New("capability_snapshot_too_large")
			}
			response.Body = &boundedMCPBody{ReadCloser: response.Body, remaining: remoteMCPSnapshotLimit}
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

func remoteMCPMessage(data []byte, target *RemoteCapabilityTarget, bound bool, authorization ...*access.Context) (string, bool) {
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
		if target.Policy != nil {
			policy, exists := target.Policy.Tools[str(params["name"])]
			if !exists || policy.Mode == "operation" || len(authorization) != 1 || !remotePolicyAllows(authorization[0], policy) || params["_meta"] != nil || arguments["_meta"] != nil {
				return method, false
			}
			if policy.Scope == "device" {
				return method, arguments["sessionId"] == nil && arguments["session_id"] == nil
			}
			other := "sessionId"
			if policy.SessionField == other {
				other = "session_id"
			}
			sessionID := str(arguments[policy.SessionField])
			return method, arguments[other] == nil && sessionID != "" && target.SessionExists != nil && target.SessionExists(sessionID)
		}
		sessionID := str(arguments["session_id"])
		return method, sessionID != "" && slices.Contains(target.Tools, str(params["name"])) && target.SessionExists != nil && target.SessionExists(sessionID)
	case "":
		return method, bound && message["method"] == nil && len(id) > 0 && (len(message["result"]) > 0 || len(message["error"]) > 0)
	default:
		return method, false
	}
}

func remotePolicyAllows(auth *access.Context, policy capability.RemoteToolPolicy) bool {
	if auth == nil {
		return false
	}
	for _, permission := range policy.Permissions {
		if !auth.Allows(permission) {
			return false
		}
	}
	return true
}

// POST 响应有界；GET 通知流按连接生命周期保留，不用累计字节终止正常订阅。
type boundedMCPBody struct {
	io.ReadCloser
	remaining int64
}

func (b *boundedMCPBody) Read(p []byte) (int, error) {
	if b.remaining < 0 {
		return 0, errors.New("capability_snapshot_too_large")
	}
	if int64(len(p)) > b.remaining+1 {
		p = p[:b.remaining+1]
	}
	n, err := b.ReadCloser.Read(p)
	b.remaining -= int64(n)
	if b.remaining < 0 {
		return 0, errors.New("capability_snapshot_too_large")
	}
	return n, err
}

// IsCapabilityOperation 只负责分流；受理器再次校验完整命令和授权。
func IsCapabilityOperation(data []byte, policy *capability.RemotePolicy) bool {
	if policy == nil {
		return false
	}
	var request map[string]json.RawMessage
	var params map[string]json.RawMessage
	var method, name string
	if json.Unmarshal(data, &request) != nil || json.Unmarshal(request["method"], &method) != nil || method != "tools/call" || json.Unmarshal(request["params"], &params) != nil || json.Unmarshal(params["name"], &name) != nil {
		return false
	}
	rule, ok := policy.Tools[name]
	return ok && rule.Mode == "operation"
}

func CapabilityObserver(auth *access.Context) string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(mcpOwner(auth))))
}
