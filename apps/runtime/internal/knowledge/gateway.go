// [INPUT]: 依赖既有 MCP 入口、账号身份、选库预检查询、会话 ID 与工作目录与显式选择。
// [OUTPUT]: 提供 Gateway 与知识库停用错误；签发会话凭据，撤销旧连接并代理原始 MCP 流量。
// [POS]: 会话凭据与连接生命周期边界；范围检查交给 policy.go，业务操作和权限归服务端。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package knowledge

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"maps"
	"net/http"
	"slices"
	"strings"
	"sync"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

const Path = "/knowledge/mcp"

var ErrUnavailable = errors.New("所选知识库已停用或无权访问，请重新选择")

type Lookup func(context.Context, string) (map[string]any, error)

type Gateway struct {
	mu       sync.Mutex
	base     string
	sessions map[string]*scope
	tokens   map[string]*scope
	lookup   Lookup
	userID   string
}

type scope struct {
	token, fingerprint string
	proxy              http.Handler
	ctx                context.Context
	cancel             context.CancelFunc
}

func New(lookup Lookup, userID string) *Gateway {
	return &Gateway{sessions: map[string]*scope{}, tokens: map[string]*scope{}, lookup: lookup, userID: userID}
}

func (g *Gateway) Attach(base string) { g.mu.Lock(); g.base = base; g.mu.Unlock() }

func (g *Gateway) Validate(ctx context.Context, ids []string) error {
	clean, err := store.ValidateKnowledgeSelection(ids)
	if err != nil {
		return err
	}
	if len(clean) > 0 && g.lookup == nil {
		return errors.New("知识库暂不可用，请登录后重试")
	}
	for _, id := range clean {
		item, err := g.lookup(ctx, id)
		if err != nil {
			return err
		}
		if item["id"] != id || item["enabled"] != true {
			return ErrUnavailable
		}
	}
	return nil
}

// Bind 只在配置实际改变时换凭据；替换前取消旧请求，失败时不恢复宽范围。
func (g *Gateway) Bind(sessionID, cwd string, upstream engine.MCPServer, ids []string) engine.MCPServer {
	g.mu.Lock()
	defer g.mu.Unlock()
	clean, err := store.ValidateKnowledgeSelection(ids)
	target, targetErr := proxyURL(upstream.URL)
	if err != nil || targetErr != nil || sessionID == "" || len(clean) == 0 || g.base == "" || upstream.Enabled != nil && !*upstream.Enabled {
		g.forget(sessionID)
		disabled := false
		upstream.Enabled = &disabled
		upstream.URL = ""
		upstream.Headers = nil
		return upstream
	}
	slices.Sort(clean)
	fingerprint, _ := json.Marshal(struct {
		IDs    []string
		Server engine.MCPServer
		Cwd    string
	}{clean, upstream, cwd})
	entry := g.sessions[sessionID]
	if entry == nil || entry.fingerprint != string(fingerprint) {
		g.forget(sessionID)
		ctx, cancel := context.WithCancel(context.Background())
		policy := newToolPolicy(clean, upstream, g.userID)
		policy.cwd = cwd
		policy.sessionID = sessionID
		policy.proxy = newProxy(target, maps.Clone(upstream.Headers), policy.catalogResponse)
		entry = &scope{token: rand.Text(), fingerprint: string(fingerprint), proxy: policy, ctx: ctx, cancel: cancel}
		g.sessions[sessionID], g.tokens[entry.token] = entry, entry
	}
	upstream.URL = g.base + Path
	upstream.TLSInsecureSkipVerify = false
	upstream.Headers = map[string]string{"Authorization": "Bearer " + entry.token}
	upstream.Description = "仅访问本会话选定的知识库；先读取工具目录，再用 kb_list 查看可用范围。新建知识库须手动选入会话后才能访问。"
	return upstream
}

func (g *Gateway) forget(id string) {
	if entry := g.sessions[id]; entry != nil {
		entry.cancel()
		delete(g.tokens, entry.token)
		delete(g.sessions, id)
	}
}

func (g *Gateway) Forget(id string) { g.mu.Lock(); defer g.mu.Unlock(); g.forget(id) }

// 模型提交路径；大文件的 Base64 仅由执行设备生成。
const maxClientBodyBytes = 64 << 20

func (g *Gateway) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	scheme, token, authenticated := strings.Cut(r.Header.Get("Authorization"), " ")
	g.mu.Lock()
	entry := g.tokens[token]
	g.mu.Unlock()
	if !authenticated || !strings.EqualFold(scheme, "Bearer") || entry == nil || entry.ctx.Err() != nil {
		http.Error(w, "knowledge_scope_expired", http.StatusUnauthorized)
		return
	}
	if r.ContentLength > maxClientBodyBytes {
		http.Error(w, "knowledge_request_too_large", http.StatusRequestEntityTooLarge)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxClientBodyBytes)
	ctx, cancel := context.WithCancel(r.Context())
	stop := context.AfterFunc(entry.ctx, cancel)
	defer func() { stop(); cancel() }()
	entry.proxy.ServeHTTP(w, r.WithContext(ctx))
}
