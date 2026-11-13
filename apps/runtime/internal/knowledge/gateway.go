// [INPUT]: 依赖服务端 MCP 配置、知识库详情查询与会话显式选择。
// [OUTPUT]: 提供 Gateway 与知识库停用错误；签发会话凭据、撤销旧范围、校验 MCP 请求并转发。
// [POS]: 只约束知识库访问范围；服务端继续执行鉴权、检索和文档操作。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package knowledge

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

const Path = "/knowledge/mcp"
const maxResponseBytes = 16 << 20

var ErrUnavailable = errors.New("所选知识库已停用或无权访问，请重新选择")

type Lookup func(context.Context, string) (map[string]any, error)

type Gateway struct {
	mu       sync.Mutex
	base     string
	sessions map[string]*scope
	tokens   map[string]*scope
	lookup   Lookup
	userID   string
	client   *http.Client
}

type scope struct {
	token, fingerprint string
	ids                []string
	upstream           engine.MCPServer
	ctx                context.Context
	cancel             context.CancelFunc
}

func New(lookup Lookup, userID string) *Gateway {
	return &Gateway{sessions: map[string]*scope{}, tokens: map[string]*scope{}, lookup: lookup, userID: userID,
		client: &http.Client{Timeout: 45 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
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
func (g *Gateway) Bind(sessionID string, upstream engine.MCPServer, ids []string) engine.MCPServer {
	g.mu.Lock()
	defer g.mu.Unlock()
	clean, err := store.ValidateKnowledgeSelection(ids)
	if err != nil || sessionID == "" || len(clean) == 0 || g.base == "" {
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
	}{clean, upstream})
	entry := g.sessions[sessionID]
	if entry == nil || entry.fingerprint != string(fingerprint) {
		g.forget(sessionID)
		ctx, cancel := context.WithCancel(context.Background())
		upstream.Headers = maps.Clone(upstream.Headers)
		upstream.ToolStates = maps.Clone(upstream.ToolStates)
		if upstream.ToolFilter != nil {
			upstream.ToolFilter = &engine.ToolFilter{Whitelist: slices.Clone(upstream.ToolFilter.Whitelist), Blacklist: slices.Clone(upstream.ToolFilter.Blacklist)}
		}
		entry = &scope{token: rand.Text(), fingerprint: string(fingerprint), ids: clean, upstream: upstream, ctx: ctx, cancel: cancel}
		g.sessions[sessionID], g.tokens[entry.token] = entry, entry
	}
	upstream.URL = g.base + Path
	upstream.TLSInsecureSkipVerify = false
	upstream.Headers = map[string]string{"Authorization": "Bearer " + entry.token}
	upstream.Description = "仅访问本会话选定的知识库；先用 kb_list 查看所选资料，再检索或读取文档。"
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

type request struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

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
	if r.Method == http.MethodDelete {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "POST, DELETE")
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	var input request
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 2<<20))
	if err != nil || json.Unmarshal(body, &input) != nil || input.JSONRPC != "2.0" || input.Method == "" {
		reply(w, nil, nil, errors.New("无效的知识库请求"))
		return
	}
	ctx, cancel := context.WithCancel(r.Context())
	stop := context.AfterFunc(entry.ctx, cancel)
	defer func() { stop(); cancel() }()
	if strings.HasPrefix(input.Method, "notifications/") && len(input.ID) == 0 {
		w.WriteHeader(http.StatusAccepted)
		return
	}
	if len(input.ID) == 0 {
		reply(w, nil, nil, errors.New("缺少请求标识"))
		return
	}
	var result map[string]any
	switch input.Method {
	case "initialize", "ping":
		result, err = g.forward(ctx, entry, input.Method, input.Params)
	case "tools/list":
		result, err = g.tools(ctx, entry)
	case "tools/call":
		result, err = g.call(ctx, entry, input.Params)
	default:
		err = errors.New("不支持此知识库方法")
	}
	if entry.ctx.Err() != nil {
		result, err = nil, errors.New("知识库选择已变更，请重新调用")
	}
	reply(w, input.ID, result, err)
}

func reply(w http.ResponseWriter, id json.RawMessage, result map[string]any, err error) {
	w.Header().Set("Content-Type", "application/json")
	out := map[string]any{"jsonrpc": "2.0", "id": id}
	if err != nil {
		out["error"] = map[string]any{"code": -32602, "message": err.Error()}
	} else {
		out["result"] = result
	}
	_ = json.NewEncoder(w).Encode(out)
}

// forward 不透传调用方的凭据或重定向；请求取消和正文预算覆盖所有服务端调用。
func (g *Gateway) forward(ctx context.Context, entry *scope, method string, params any) (map[string]any, error) {
	body, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, entry.upstream.URL, bytes.NewReader(body))
	if err != nil {
		return nil, errors.New("知识库服务地址无效")
	}
	for k, v := range entry.upstream.Headers {
		req.Header.Set(k, v)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	response, err := g.client.Do(req)
	if err != nil {
		return nil, errors.New("知识库请求未完成，请重试")
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, errors.New("知识库服务暂不可用或权限已变更，请刷新后重试")
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, maxResponseBytes+1))
	var out struct {
		Result map[string]any  `json:"result"`
		Error  json.RawMessage `json:"error"`
	}
	if err != nil || len(data) > maxResponseBytes || json.Unmarshal(data, &out) != nil || out.Result == nil {
		return nil, errors.New("知识库服务返回了无效响应")
	}
	return out.Result, nil
}
