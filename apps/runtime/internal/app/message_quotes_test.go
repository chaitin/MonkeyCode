// [INPUT]: 依赖实际队列参数解析与引用协议。
// [OUTPUT]: 验证省略、显式移除、跨会话与引用-only 请求的区别。
// [POS]: 独立消息引用入口回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"encoding/json"
	"testing"
)

func TestQueueQuotePresenceAndValidation(t *testing.T) {
	quote := map[string]any{"sessionId": "session", "messageId": "a-source", "role": "assistant", "at": float64(1700000000000), "text": "引用正文"}
	base := func(action string) params {
		return params{"sessionId": "session", "action": action, "id": "message", "text": "新的要求"}
	}
	omitted, err := parseQueueRequest(base("update"))
	if err != nil || omitted.HasQuote || omitted.Quote != nil {
		t.Fatalf("omitted: %+v %v", omitted, err)
	}
	removed := base("update")
	removed["quote"] = nil
	parsed, err := parseQueueRequest(removed)
	if err != nil || !parsed.HasQuote || parsed.Quote != nil {
		t.Fatalf("remove: %+v %v", parsed, err)
	}
	added := base("add")
	added["quote"] = quote
	parsed, err = parseQueueRequest(added)
	if err != nil || parsed.Quote == nil || parsed.Quote.Text != "引用正文" {
		t.Fatalf("add: %+v %v", parsed, err)
	}
	for _, action := range []string{"add", "update"} {
		for _, kind := range []string{"empty", "other", "malformed"} {
			input := base(action)
			data, _ := json.Marshal(quote)
			var copy map[string]any
			_ = json.Unmarshal(data, &copy)
			input["quote"] = copy
			switch kind {
			case "empty":
				input["text"] = " \n"
			case "other":
				copy["sessionId"] = "other"
			case "malformed":
				copy["selection"] = map[string]any{"start": 1, "end": 1}
			}
			if _, err := parseQueueRequest(input); err == nil {
				t.Fatalf("accepted %s %s", action, kind)
			}
		}
	}
}
