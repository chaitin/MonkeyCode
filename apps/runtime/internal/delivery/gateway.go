// [INPUT]: 内置 PresentFiles 的纯参数和引擎可信调用身份。
// [OUTPUT]: 严格参数校验、默认展示意图与规范化参数摘要。
// [POS]: runtime 成果校验边界；不再提供 MCP 服务或范围凭据。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package delivery

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"strings"
)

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
