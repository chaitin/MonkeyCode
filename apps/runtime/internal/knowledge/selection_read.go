// [INPUT]: 依赖已发现且启用的 kb_get、会话选库与 proxy.go 的统一 gateway 请求。
// [OUTPUT]: 读取并核对所选库详情；聚合失败保留 HTTP/MCP 错误，重绑外层请求 ID。
// [POS]: selection.go 的执行期读取边界；不持有 OAuth 查询回调，不回退 REST。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package knowledge

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"slices"
)

type mcpFailure struct {
	status int
	header http.Header
	body   []byte
}

func (*mcpFailure) Error() string { return "knowledge_mcp_failed" }

func (failure *mcpFailure) reply(w http.ResponseWriter, id json.RawMessage) {
	body := failure.body
	var envelope map[string]json.RawMessage
	if json.Unmarshal(body, &envelope) == nil && envelope != nil {
		if _, rpc := envelope["jsonrpc"]; rpc {
			envelope["id"] = id
			body, _ = json.Marshal(envelope)
		}
	}
	for _, name := range []string{"Content-Type", "WWW-Authenticate", "Retry-After", "Mcp-Session-Id", "Mcp-Protocol-Version"} {
		if values := failure.header.Values(name); len(values) > 0 {
			w.Header()[http.CanonicalHeaderKey(name)] = append([]string(nil), values...)
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(failure.status)
	_, _ = w.Write(body)
}

func unavailableMCP() error {
	return &mcpFailure{
		status: http.StatusBadGateway,
		header: http.Header{"Content-Type": {"text/plain; charset=utf-8"}},
		body:   []byte("knowledge_proxy_unavailable\n"),
	}
}

func (p *toolPolicy) readSelected(request *http.Request, id string) (map[string]any, error) {
	p.mu.RLock()
	rule, enabled := p.rules["kb_get"]
	p.mu.RUnlock()
	if !enabled || !rule.single || rule.multiple {
		return nil, errors.New("当前 MCP gateway 未提供或未启用 kb_get，无法读取所选库的列表和标签")
	}
	if !slices.Contains(p.ids, id) {
		return nil, errScope
	}
	callID := "knowledge-lookup-" + rand.Text()
	body, _ := json.Marshal(map[string]any{
		"jsonrpc": "2.0", "id": callID, "method": "tools/call",
		"params": map[string]any{"name": "kb_get", "arguments": map[string]any{"kb_id": id}},
	})
	response, err := p.proxy.requestJSON(request, body)
	if err != nil {
		return nil, unavailableMCP()
	}
	defer response.Body.Close()
	data, err := io.ReadAll(response.Body)
	if err != nil {
		return nil, unavailableMCP()
	}
	failure := &mcpFailure{status: response.StatusCode, header: response.Header, body: data}
	if response.StatusCode != http.StatusOK {
		return nil, failure
	}
	var envelope struct {
		JSONRPC string          `json:"jsonrpc"`
		ID      string          `json:"id"`
		Error   json.RawMessage `json:"error"`
		Result  struct {
			IsError           bool            `json:"isError"`
			StructuredContent json.RawMessage `json:"structuredContent"`
		} `json:"result"`
	}
	if json.Unmarshal(data, &envelope) != nil || envelope.JSONRPC != "2.0" || envelope.ID != callID {
		return nil, unavailableMCP()
	}
	if len(envelope.Error) > 0 && !bytes.Equal(envelope.Error, []byte("null")) || envelope.Result.IsError {
		return nil, failure
	}
	var item map[string]any
	decoder := json.NewDecoder(bytes.NewReader(envelope.Result.StructuredContent))
	decoder.UseNumber()
	if decoder.Decode(&item) != nil || item == nil {
		return nil, unavailableMCP()
	}
	if item["id"] != id || item["enabled"] != true {
		return nil, ErrUnavailable
	}
	return item, nil
}
