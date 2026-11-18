// [INPUT]: 依赖会话凭据、引擎注入的调用元数据和交付受理回调。
// [OUTPUT]: 提供只含 present_files 的本机 MCP 服务和严格参数校验。
// [POS]: 独立于 renderer 与知识库的 runtime 内置服务。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package delivery

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"sync"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
)

const Path = "/deliverables/mcp"
const ServerName = "monkey_deliverables"

type Item struct {
	Target string `json:"target"`
	Title  string `json:"title,omitempty"`
}
type Request struct {
	Items       []Item `json:"items"`
	Display     string `json:"display,omitempty"`
	Explanation string `json:"explanation,omitempty"`
}
type Meta struct {
	SessionID       string `json:"session_id"`
	ParentSessionID string `json:"parent_session_id"`
	ToolCallID      string `json:"tool_call_id"`
}

func Parse(raw json.RawMessage) (Request, string, error) {
	var r Request
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if dec.Decode(&r) != nil || len(r.Items) == 0 || len(r.Items) > 16 || len(r.Explanation) > 2000 {
		return r, "", errors.New("交付需要 1 至 16 个对象，说明不能超过 2000 字节")
	}
	var extra any
	if dec.Decode(&extra) != io.EOF {
		return r, "", errors.New("交付参数不是单个 JSON 对象")
	}
	if r.Display == "" {
		r.Display = "none"
	}
	if r.Display != "none" && r.Display != "auto" {
		return r, "", errors.New("display 只支持 auto 或 none")
	}
	for _, i := range r.Items {
		if strings.TrimSpace(i.Target) == "" || len(i.Target) > 4096 || len(i.Title) > 500 || strings.ContainsAny(i.Target, "\x00\r\n") {
			return r, "", errors.New("交付目标或标题无效")
		}
	}
	canonical, _ := json.Marshal(r)
	sum := sha256.Sum256(canonical)
	return r, hex.EncodeToString(sum[:]), nil
}

type Handler func(context.Context, string, Meta, Request, string) (any, error)
type scope struct {
	id, token string
	ctx       context.Context
	cancel    context.CancelFunc
}
type Gateway struct {
	mu       sync.Mutex
	base     string
	sessions map[string]*scope
	tokens   map[string]*scope
	handle   Handler
}

func New(h Handler) *Gateway {
	return &Gateway{sessions: map[string]*scope{}, tokens: map[string]*scope{}, handle: h}
}
func (g *Gateway) Attach(base string) { g.mu.Lock(); defer g.mu.Unlock(); g.base = base }
func (g *Gateway) Bind(id string) *engine.MCPServer {
	g.mu.Lock()
	defer g.mu.Unlock()
	if id == "" || g.base == "" {
		return nil
	}
	s := g.sessions[id]
	if s == nil {
		ctx, cancel := context.WithCancel(context.Background())
		s = &scope{id: id, token: rand.Text(), ctx: ctx, cancel: cancel}
		g.sessions[id] = s
		g.tokens[s.token] = s
	}
	return &engine.MCPServer{Name: ServerName, DisplayName: "成果交付", Description: "明确交付用户需要的成果；不是文件改动清单。", Transport: "streamable-http", URL: g.base + Path, Headers: map[string]string{"Authorization": "Bearer " + s.token}, ToolStates: map[string]bool{"present_files": true}}
}
func (g *Gateway) Forget(id string) { g.mu.Lock(); defer g.mu.Unlock(); g.forget(id) }
func (g *Gateway) forget(id string) {
	if s := g.sessions[id]; s != nil {
		s.cancel()
		delete(g.tokens, s.token)
		delete(g.sessions, id)
	}
}
func (g *Gateway) Reset() {
	g.mu.Lock()
	defer g.mu.Unlock()
	for id := range g.sessions {
		g.forget(id)
	}
}

var schema = json.RawMessage(`{"type":"object","properties":{"items":{"type":"array","minItems":1,"maxItems":16,"items":{"type":"object","properties":{"target":{"type":"string","description":"执行设备上的文件绝对路径，或已启动并验证的 HTTP(S) 应用入口"},"title":{"type":"string","description":"可选显示名称"}},"required":["target"],"additionalProperties":false}},"display":{"type":"string","enum":["auto","none"],"default":"none","description":"auto 仅请求按固定类型和前台策略首次展示主产物；用户说不要打开时用 none"},"explanation":{"type":"string"}},"required":["items"],"additionalProperties":false}`)

func (g *Gateway) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	scheme, token, ok := strings.Cut(r.Header.Get("Authorization"), " ")
	g.mu.Lock()
	s := g.tokens[token]
	g.mu.Unlock()
	if !ok || !strings.EqualFold(scheme, "Bearer") || s == nil || s.ctx.Err() != nil {
		http.Error(w, "delivery_scope_expired", http.StatusUnauthorized)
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
	var in struct {
		JSONRPC string          `json:"jsonrpc"`
		ID      json.RawMessage `json:"id"`
		Method  string          `json:"method"`
		Params  json.RawMessage `json:"params"`
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 80<<10))
	if err != nil || json.Unmarshal(body, &in) != nil || in.JSONRPC != "2.0" {
		reply(w, nil, nil, errors.New("无效 MCP 请求"))
		return
	}
	if strings.HasPrefix(in.Method, "notifications/") && len(in.ID) == 0 {
		w.WriteHeader(http.StatusAccepted)
		return
	}
	if len(in.ID) == 0 {
		reply(w, nil, nil, errors.New("缺少请求标识"))
		return
	}
	ctx, cancel := context.WithCancel(r.Context())
	stop := context.AfterFunc(s.ctx, cancel)
	defer func() { stop(); cancel() }()
	var result any
	switch in.Method {
	case "initialize":
		result = map[string]any{"protocolVersion": "2024-11-05", "capabilities": map[string]any{"tools": map[string]any{}}, "serverInfo": map[string]any{"name": "monkeyai-deliverables", "version": "1"}}
	case "ping":
		result = map[string]any{}
	case "tools/list":
		result = map[string]any{"tools": []any{map[string]any{"name": "present_files", "description": "将用户需要查看、使用、下载或确认的成果明确交付到本轮回复末尾。只选择实际成果，不提交全部修改文件。第一项是主产物。需要后端的应用须先用原有命令启动并验证，再交付入口；本工具不执行命令。默认只留卡片；auto 请求也不能绕过固定类型、首次交付或前台限制。返回交付成功不等于界面已打开。", "inputSchema": schema}}}
	case "tools/call":
		var p struct {
			Name      string          `json:"name"`
			Arguments json.RawMessage `json:"arguments"`
			Meta      Meta            `json:"_meta"`
		}
		if json.Unmarshal(in.Params, &p) != nil || p.Name != "present_files" || p.Meta.SessionID == "" || p.Meta.ToolCallID == "" {
			err = errors.New("缺少可信工具调用上下文")
			break
		}
		var req Request
		var hash string
		req, hash, err = Parse(p.Arguments)
		if err == nil {
			result, err = g.handle(ctx, s.id, p.Meta, req, hash)
		}
		if err == nil {
			data, _ := json.Marshal(result)
			result = map[string]any{"content": []any{map[string]any{"type": "text", "text": string(data)}}, "structuredContent": result}
		}
	default:
		err = errors.New("不支持的交付 MCP 方法")
	}
	if ctx.Err() != nil {
		result = nil
		err = errors.New("交付会话已失效，请读取交付记录确认受理结果")
	}
	reply(w, in.ID, result, err)
}
func reply(w http.ResponseWriter, id json.RawMessage, result any, err error) {
	w.Header().Set("Content-Type", "application/json")
	out := map[string]any{"jsonrpc": "2.0", "id": id}
	if err != nil {
		out["error"] = map[string]any{"code": -32602, "message": err.Error()}
	} else {
		out["result"] = result
	}
	_ = json.NewEncoder(w).Encode(out)
}
