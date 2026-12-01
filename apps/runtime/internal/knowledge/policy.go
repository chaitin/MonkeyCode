// [INPUT]: 依赖会话选库、服务端工具目录、连接器工具开关、图片与原件文件适配及 MCP 代理。
// [OUTPUT]: 按已发现的范围规则检查调用并提示误用的范围字段；补齐 kb_ids，并将图片和原件路径转为服务端上传参数。
// [POS]: 本地 MCP 范围边界；catalog.go 识别规则，selection.go 聚合所选库，文件适配在选库校验后执行。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package knowledge

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/http"
	"slices"
	"strings"
	"sync"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
)

var errScope = errors.New("只能访问本会话选中的知识库，请先用 kb_list 查看可用范围")
var errTool = errors.New("工具未启用或未声明可识别的知识库范围，请先刷新工具目录")

type toolRule struct {
	single, multiple bool
	legacyImageModel bool
	maxEncodedUpload int
}

type toolPolicy struct {
	mu         sync.RWMutex
	rules      map[string]toolRule
	generation uint64
	ids        []string
	states     map[string]bool
	filter     *engine.ToolFilter
	userID     string
	sessionID  string
	cwd        string
	proxy      *mcpProxy
}

type catalogRequestKey struct{}

func newToolPolicy(ids []string, upstream engine.MCPServer, userID string) *toolPolicy {
	p := &toolPolicy{ids: slices.Clone(ids), states: maps.Clone(upstream.ToolStates), userID: userID, rules: map[string]toolRule{}}
	if upstream.ToolFilter != nil {
		p.filter = &engine.ToolFilter{Whitelist: slices.Clone(upstream.ToolFilter.Whitelist), Blacklist: slices.Clone(upstream.ToolFilter.Blacklist)}
	}
	return p
}

func (p *toolPolicy) enabled(name string) bool {
	if value, ok := p.states[name]; ok && !value {
		return false
	}
	return p.filter == nil || !slices.Contains(p.filter.Blacklist, name) && (len(p.filter.Whitelist) == 0 || slices.Contains(p.filter.Whitelist, name))
}

func (p *toolPolicy) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	// 当前上游无会话流；关闭本地连接不发送账号级删除请求。
	if r.Method == http.MethodDelete {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "POST, DELETE")
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	body, err := io.ReadAll(r.Body)
	_ = r.Body.Close()
	if err != nil {
		var limit *http.MaxBytesError
		if errors.As(err, &limit) {
			http.Error(w, "knowledge_request_too_large", http.StatusRequestEntityTooLarge)
		} else {
			http.Error(w, "invalid_knowledge_request", http.StatusBadRequest)
		}
		return
	}
	envelope, err := rpcObject(body, "jsonrpc", "id", "method", "params")
	var version, method string
	if err != nil || json.Unmarshal(envelope["jsonrpc"], &version) != nil || version != "2.0" || json.Unmarshal(envelope["method"], &method) != nil {
		policyReply(w, nil, nil, errors.New("无效的知识库请求"))
		return
	}
	id := envelope["id"]
	switch method {
	case "notifications/initialized", "notifications/cancelled":
		if len(id) != 0 {
			policyReply(w, id, nil, errors.New("通知不能包含请求标识"))
			return
		}
	case "initialize", "ping", "tools/list", "tools/call":
		if len(id) == 0 || bytes.Equal(id, []byte("null")) {
			policyReply(w, nil, nil, errors.New("缺少请求标识"))
			return
		}
	default:
		policyReply(w, id, nil, errors.New("此知识库方法未声明可识别的访问范围"))
		return
	}
	if method == "tools/list" {
		var params struct {
			Cursor string `json:"cursor"`
		}
		if raw := envelope["params"]; len(raw) > 0 && json.Unmarshal(raw, &params) != nil {
			policyReply(w, id, nil, errors.New("无效的工具目录参数"))
			return
		}
		// 完整刷新立即撤销旧规则；后续分页只补充新目录。
		p.mu.Lock()
		if params.Cursor == "" {
			p.rules = map[string]toolRule{}
			p.generation++
		}
		generation := p.generation
		p.mu.Unlock()
		r = r.WithContext(context.WithValue(r.Context(), catalogRequestKey{}, generation))
	}
	if method == "tools/call" {
		params, err := rpcObject(envelope["params"], "name", "arguments")
		var name string
		if err != nil || json.Unmarshal(params["name"], &name) != nil {
			policyReply(w, id, nil, errTool)
			return
		}
		p.mu.RLock()
		rule, allowed := p.rules[name]
		p.mu.RUnlock()
		if !allowed {
			policyReply(w, id, nil, errTool)
			return
		}
		raw := params["arguments"]
		if len(raw) == 0 || bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
			raw = json.RawMessage(`{}`)
		}
		args, err := rpcObject(raw, "kb_id", "kb_ids")
		if err != nil {
			policyReply(w, id, nil, errScope)
			return
		}
		if name == "kb_list" || name == "kb_list_tags" {
			var localArgs map[string]any
			_ = json.Unmarshal(raw, &localArgs)
			var result map[string]any
			if name == "kb_list" {
				result, err = p.list(r, localArgs)
			} else if len(localArgs) != 0 {
				err = errors.New("标签列表不接受参数")
			} else {
				result, err = p.tags(r)
			}
			if r.Context().Err() != nil {
				result, err = nil, r.Context().Err()
			}
			policyReply(w, id, result, err)
			return
		}
		changed, err := p.restrict(name, rule, args)
		if err != nil {
			policyReply(w, id, nil, err)
			return
		}
		var upload []byte
		switch name {
		case imageUploadTool:
			upload, err = p.imageArguments(r.Context(), args, rule.maxEncodedUpload)
		case fileImportTool:
			upload, err = p.fileImportArguments(r.Context(), args, rule)
		}
		if err != nil {
			policyReply(w, id, nil, err)
			return
		}
		if upload != nil || changed {
			// 一次编码完整请求，避免为每层 JSON 重复分配整份 Base64。
			var arguments any = args
			if upload != nil {
				arguments = withRPCField(args, "data_base64", upload)
			}
			body, err = json.Marshal(withRPCField(envelope, "params", withRPCField(params, "arguments", arguments)))
			if err != nil {
				policyReply(w, id, nil, err)
				return
			}
		}
	}
	if len(body) > maxProxyBodyBytes {
		http.Error(w, "knowledge_request_too_large", http.StatusRequestEntityTooLarge)
		return
	}
	r.Body = io.NopCloser(bytes.NewReader(body))
	r.ContentLength = int64(len(body))
	r.TransferEncoding = nil
	p.proxy.ServeHTTP(w, r)
}

func withRPCField(object map[string]json.RawMessage, key string, value any) map[string]any {
	out := make(map[string]any, len(object)+1)
	for field, raw := range object {
		out[field] = raw
	}
	out[key] = value
	return out
}

func (p *toolPolicy) restrict(name string, rule toolRule, args map[string]json.RawMessage) (bool, error) {
	// 模型常把单库与多库参数混用；直接指出正确字段，避免只回一句范围错误再让它查目录。
	if _, exists := args["kb_id"]; exists && !rule.single {
		return false, fmt.Errorf("%s 工具需要将知识库 ID 作为数组传入 kb_ids 字段，请重试", name)
	}
	if _, exists := args["kb_ids"]; exists && !rule.multiple {
		return false, fmt.Errorf("%s 工具只支持传入单一知识库 ID 到 kb_id 字段，请重试", name)
	}
	if raw := args["kb_id"]; rule.single {
		var id string
		if json.Unmarshal(raw, &id) != nil || !slices.Contains(p.ids, id) {
			return false, errScope
		}
	}
	if rule.multiple {
		raw, exists := args["kb_ids"]
		var ids []string
		if exists && (json.Unmarshal(raw, &ids) != nil || ids == nil) {
			return false, errScope
		}
		for _, id := range ids {
			if !slices.Contains(p.ids, id) {
				return false, errScope
			}
		}
		if len(ids) == 0 {
			args["kb_ids"], _ = json.Marshal(p.ids)
			return true, nil
		}
	}
	return false, nil
}

// 只认协议字段的精确拼写，防止上游 Go 解码器用大小写别名覆盖范围。
func rpcObject(raw []byte, fields ...string) (map[string]json.RawMessage, error) {
	var object map[string]json.RawMessage
	if json.Unmarshal(raw, &object) != nil || object == nil {
		return nil, errors.New("参数必须为 JSON 对象")
	}
	for key := range object {
		for _, field := range fields {
			if key != field && strings.EqualFold(key, field) {
				return nil, errors.New("协议字段大小写无效")
			}
		}
	}
	return object, nil
}

func policyReply(w http.ResponseWriter, id json.RawMessage, result map[string]any, err error) {
	var failure *mcpFailure
	if errors.As(err, &failure) {
		failure.reply(w, id)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	out := map[string]any{"jsonrpc": "2.0", "id": id}
	if err != nil {
		out["error"] = map[string]any{"code": -32602, "message": err.Error()}
	} else {
		out["result"] = result
	}
	_ = json.NewEncoder(w).Encode(out)
}
