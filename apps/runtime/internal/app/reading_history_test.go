package app

import (
	"bytes"
	"encoding/json"
	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"strings"
	"testing"
)

func TestReadingHistoryProgressiveHTTP(t *testing.T) {
	a, auth, _, id := uploadApp(t, access.SessionRead, access.SessionControl)
	a.registerSessionReads()
	record := func(dir, method string, p map[string]any) {
		p["session_id"] = id
		b, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": method, "params": p})
		if _, err := a.store.Record(id, store.EventInput{Direction: dir, Message: b}); err != nil {
			t.Fatal(err)
		}
	}
	event := func(kind string, data map[string]any) {
		record("in", "event/stream", map[string]any{"type": kind, "data": data})
	}
	read := func(method, mode string, p map[string]any) []byte {
		p["sessionId"] = id
		if mode != "" {
			p["_meta"] = map[string]any{"reading": mode}
		}
		b, _ := json.Marshal(map[string]any{"method": "_monkeyai/session/" + method, "params": p})
		w := readSessionHTTP(a, auth, string(b))
		if w.Code != 200 {
			t.Fatalf("%s %s: %s", method, mode, w.Body.String())
		}
		return w.Body.Bytes()
	}
	long := strings.Repeat("大型日志", 500000)
	for _, q := range []string{"第一问", "第二问", "第三问"} {
		record("out", "session/sendMessage", map[string]any{"message": q})
		if q == "第三问" {
			event("tool_call", map[string]any{"id": "call", "name": "Bash", "input": map[string]any{"command": "私有参数"}})
			event("tool_result", map[string]any{"id": "call", "content": long})
		}
		event("model_delta", map[string]any{"text": "回答" + q})
		record("in", "turn/stopped", map[string]any{"stop_reason": "end_turn"})
	}
	raw := read("messages", "", map[string]any{})
	opening := read("messages", "open", map[string]any{})
	t.Logf("完整读取 %d 字节，首屏 %d 字节", len(raw), len(opening))
	if len(opening) > openingBudget || !bytes.Contains(opening, []byte("回答第三问")) || bytes.Contains(opening, []byte("大型日志")) || bytes.Contains(opening, []byte("私有参数")) || !bytes.Contains(raw, []byte(long)) {
		t.Fatalf("首屏投影或完整读取不正确: %s", opening)
	}
	var page struct{ Result store.HistoryPage }
	if err := json.Unmarshal(opening, &page); err != nil {
		t.Fatal(err)
	}
	p := page.Result
	if len(p.Messages) != 4 || p.OlderCursor == nil || p.Messages[3].DeferredSteps != 1 {
		t.Fatalf("首屏消息=%d", len(p.Messages))
	}
	older := read("messages", "page", map[string]any{"cursor": *p.OlderCursor, "direction": "older"})
	if !bytes.Contains(older, []byte("第一问")) {
		t.Fatal("断开了历史游标")
	}
	steps := read("messages", "steps", map[string]any{"messageId": p.Messages[3].ID})
	if !bytes.Contains(steps, []byte("deferredDetail")) || bytes.Contains(steps, []byte("大型日志")) || bytes.Contains(steps, []byte(`"command":"私有参数"`)) {
		t.Fatalf("展开步骤不应该传输入输出：%s", steps[:min(len(steps), 2048)])
	}
	detail := read("tool_output", "detail", map[string]any{"toolCallId": "call"})
	if !bytes.Contains(detail, []byte(long)) || !bytes.Contains(detail, []byte("私有参数")) {
		t.Fatal("详情不完整")
	}
	text := strings.Repeat("<&汉字", 65000)
	record("out", "session/sendMessage", map[string]any{"message": text})
	preview := read("messages", "open", map[string]any{})
	tail := read("messages", "tail", map[string]any{})
	if len(preview) > openingBudget || !bytes.Contains(preview, []byte("readingPreview")) || bytes.Contains(tail, []byte("readingPreview")) {
		t.Fatal("超长正文没有分段")
	}
	if err := json.Unmarshal(tail, &page); err != nil {
		t.Fatal(err)
	}
	found := false
	for _, m := range page.Result.Messages {
		for _, part := range m.Parts {
			if part.Text != nil && *part.Text == text {
				found = true
			}
		}
	}
	if !found {
		t.Fatal("正文未补全")
	}
}
