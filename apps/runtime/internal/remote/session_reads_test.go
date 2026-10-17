// [INPUT]: 依赖真实 TLS/yamux 中转、会话磁盘和只读访问票据。
// [OUTPUT]: 验证大历史和工具全文经过数据通道，控制连接继续响应。
// [POS]: 会话正文端到端回归；只使用公开中转地址和业务查询。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package remote_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func TestLargeSessionReadsThroughRealRelay(t *testing.T) {
	text := strings.Repeat("历史👋", 400_000)
	output := strings.Repeat("工具输出\n", 500_000)
	f := endpointSetupLease(t, false, 60_000, func(disk *store.Store, id string) {
		record := func(direction, method string, params map[string]any) {
			params["session_id"] = id
			data, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
			if _, err := disk.Record(id, store.EventInput{Direction: direction, Message: data}); err != nil {
				t.Fatal(err)
			}
		}
		record("out", "session/sendMessage", map[string]any{"message": text})
		record("in", "event/stream", map[string]any{"type": "tool_call", "data": map[string]any{"id": "tool", "name": "Bash"}})
		record("in", "event/stream", map[string]any{"type": "tool_result", "data": map[string]any{"id": "tool", "content": output}})
		record("in", "turn/stopped", map[string]any{"stop_reason": "end_turn"})
	})
	ticket := f.ticket(map[string]any{"scopes": []string{access.SessionRead}})
	ws := f.connect(ticket)
	rpc(t, ws, "initialize", map[string]any{"protocolVersion": 1})
	path := strings.TrimPrefix(ticket.Base, f.http.URL) + "read/session"
	read := func(method string, params any) json.RawMessage {
		t.Helper()
		code, data := f.request(http.MethodPost, path, ticket.Token, map[string]any{"method": method, "params": params})
		if code != http.StatusOK {
			t.Fatalf("read %s: %d %.300s", method, code, data)
		}
		if len(data) <= 2<<20 {
			t.Fatal("fixture did not exceed control budget")
		}
		var response struct {
			Target device.Identity `json:"target"`
			Result json.RawMessage `json:"result"`
		}
		if err := json.Unmarshal(data, &response); err != nil {
			t.Fatal(err)
		}
		if response.Target != f.id {
			t.Fatal("wrong target")
		}
		return response.Result
	}
	history := read("_monkeyai/session/messages", map[string]any{"sessionId": f.sessionID})
	var page store.HistoryPage
	if err := json.Unmarshal(history, &page); err != nil {
		t.Fatal(err)
	}
	found := false
	for _, message := range page.Messages {
		for _, part := range message.Parts {
			if part.Text != nil && *part.Text == text {
				found = true
			}
		}
	}
	if !found && page.OlderCursor != nil {
		history = read("_monkeyai/session/messages", map[string]any{"sessionId": f.sessionID, "cursor": *page.OlderCursor, "direction": "older"})
		if err := json.Unmarshal(history, &page); err != nil {
			t.Fatal(err)
		}
		for _, message := range page.Messages {
			for _, part := range message.Parts {
				if part.Text != nil && *part.Text == text {
					found = true
				}
			}
		}
	}
	if !found {
		t.Fatalf("history was truncated: %d messages, %d response bytes", len(page.Messages), len(history))
	}
	tool := read("_monkeyai/session/tool_output", map[string]any{"sessionId": f.sessionID, "toolCallId": "tool"})
	var result struct {
		Output string `json:"output"`
		Length int    `json:"length"`
	}
	if err := json.Unmarshal(tool, &result); err != nil {
		t.Fatal(err)
	}
	if result.Output != output || result.Length != utf8.RuneCountInString(output) {
		t.Fatal("tool output lost text")
	}
	if response := rpc(t, ws, "session/list", map[string]any{}); response["error"] != nil || !bytes.Contains(response["result"], []byte(f.sessionID)) {
		t.Fatal("control connection failed after data reads")
	}
	if code, _ := f.request(http.MethodPost, path, ticket.Token, map[string]any{"method": "session/new", "params": map[string]any{}}); code != http.StatusForbidden {
		t.Fatalf("read route accepted mutation: %d", code)
	}
}

func TestQueueReadsThroughRealRelayWithoutWritePermission(t *testing.T) {
	text := strings.Repeat("待发送👋", 300_000)
	f := endpointSetupLease(t, false, 60_000, func(disk *store.Store, id string) {
		if _, err := disk.SetQueue(id, store.SessionQueue{Paused: true, Messages: []store.QueuedMessage{{ID: "queued", Text: text}}}); err != nil {
			t.Fatal(err)
		}
	})
	ticket := f.ticket(map[string]any{"scopes": []string{access.SessionRead}})
	ws := f.connect(ticket)
	rpc(t, ws, "initialize", map[string]any{"protocolVersion": 1, "clientCapabilities": map[string]any{"_meta": map[string]any{"queueHTTP": true}}})
	params := map[string]any{"sessionId": f.sessionID, "action": "get"}
	reply := rpc(t, ws, "_monkeyai/session/queue", params)
	if !bytes.Contains(reply["result"], []byte(`"queueChanged":true`)) || len(reply["result"]) > 1024 {
		t.Fatalf("control receipt: %.200s", reply["result"])
	}
	path := strings.TrimPrefix(ticket.Base, f.http.URL) + "read/session"
	code, body := f.request(http.MethodPost, path, ticket.Token, map[string]any{"method": "_monkeyai/session/queue", "params": params})
	var response struct {
		Target device.Identity `json:"target"`
		Result struct {
			SessionID string             `json:"sessionId"`
			Queue     store.SessionQueue `json:"queue"`
		} `json:"result"`
	}
	if code != http.StatusOK || json.Unmarshal(body, &response) != nil {
		t.Fatalf("read: %d %.200s", code, body)
	}
	if response.Target != f.id || response.Result.SessionID != f.sessionID || len(response.Result.Queue.Messages) != 1 || response.Result.Queue.Messages[0].Text != text {
		t.Fatal("queue changed in transit")
	}
	params["action"] = "remove"
	params["id"] = "queued"
	if code, _ := f.request(http.MethodPost, path, ticket.Token, map[string]any{"method": "_monkeyai/session/queue", "params": params}); code == http.StatusOK {
		t.Fatal("HTTP reader accepted mutation")
	}
	if reply := rpc(t, ws, "session/list", map[string]any{}); reply["error"] != nil {
		t.Fatal("large queue closed control connection")
	}
}
