// [INPUT]: 依赖真实存储投影、消息发送入口和可控 JSON-RPC 连接。
// [OUTPUT]: 验证正文和工具摘要分流、历史原文保真、旧显示偏好不隐藏小结与进度，以及内层工具事件的参数和父调用字段隔离。
// [POS]: 实时正文预算回归；普通增量和未协商连接继续使用原通知。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func TestInnerToolCallPreservesNameInputAndProgramParent(t *testing.T) {
	for _, outerParent := range []string{"", "agent-call"} {
		t.Run("outer-parent-"+outerParent, func(t *testing.T) {
			var ev engine.Event
			payload := map[string]any{
				"type": "tool_call", "tool_call_id": "inner-1", "parent_tool_call_id": outerParent,
				"data": map[string]any{"id": "inner-1", "name": "Read", "input": map[string]any{"file_path": "README.md"}, "parent_tool_call_id": "exec-1"},
			}
			encoded, _ := json.Marshal(payload)
			if err := json.Unmarshal(encoded, &ev); err != nil {
				t.Fatal(err)
			}
			outcome := translateEngineEvent(&ev, &eventSession{}, nil)
			if len(outcome.Updates) != 1 {
				t.Fatalf("inner call was hidden: %#v", outcome)
			}
			update := outcome.Updates[0]
			if update["sessionUpdate"] != "tool_call" || update["toolCallId"] != "inner-1" || update["name"] != "Read" {
				t.Fatalf("wrong tool identity: %#v", update)
			}
			if !reflect.DeepEqual(update["rawInput"], map[string]any{"file_path": "README.md"}) {
				t.Fatalf("lost tool input: %#v", update)
			}
			if !reflect.DeepEqual(update["_meta"], map[string]any{"parentToolCallId": "exec-1"}) || ev.ParentToolCallID != outerParent {
				t.Fatalf("program parent and subagent parent were conflated: %#v", update)
			}
		})
	}
}

func TestLargeContentUsesHistoryRefreshWithoutLosingText(t *testing.T) {
	disk, err := store.NewStore(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(disk.FlushAll)
	info, err := disk.Create(&store.SessionInfo{ID: "s", Cwd: t.TempDir(), Mode: "auto", Status: "idle"})
	if err != nil {
		t.Fatal(err)
	}
	registry := NewRegistry(nil)
	client, wire := testClient(t, registry, nil)
	registry.SetSnapshots(client, true)
	registry.SetHistoryRefresh(client, true)
	registry.Watch(info.ID, client)
	m := &Manager{deps: Deps{Store: disk, Clients: registry}}
	s := &LiveSession{stored: info}
	record := func(direction, method string, params any) {
		t.Helper()
		data, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
		var err error
		s.lastEvent, err = disk.Record(info.ID, store.EventInput{Direction: direction, Message: data})
		if err != nil {
			t.Fatal(err)
		}
	}
	next := func(method string) jsonrpc.Message {
		t.Helper()
		select {
		case frame := <-wire.outgoing:
			var message jsonrpc.Message
			if json.Unmarshal(frame, &message) != nil || message.Method != method {
				t.Fatalf("unexpected notification: %.200s", frame)
			}
			if method == "_monkeyai/session/history_changed" && len(frame) > 1024 {
				t.Fatal("refresh notification contains body")
			}
			return message
		case <-time.After(time.Second):
			t.Fatal("missing notification")
			return jsonrpc.Message{}
		}
	}
	large := strings.Repeat("正文👋", 300_000)
	record("out", "session/sendMessage", map[string]any{"session_id": info.ID, "message": large})
	m.notifyUser(s, "")
	next("_monkeyai/session/history_changed")
	record("in", "event/stream", map[string]any{"session_id": info.ID, "type": "model_delta", "data": map[string]any{"text": large}})
	m.notifyClient(s, textChunk("agent_message_chunk", large), nil, false, nil)
	next("_monkeyai/session/history_changed")
	record("in", "event/stream", map[string]any{"session_id": info.ID, "type": "tool_call", "data": map[string]any{"id": "tool", "name": "Write", "input": map[string]any{"content": large}}})
	m.notifyClient(s, Update{"sessionUpdate": "tool_call", "toolCallId": "tool", "rawInput": map[string]any{"content": large}}, nil, false, nil)
	next("_monkeyai/session/history_changed")
	page, err := disk.Page(info.ID, store.PageOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Messages) != 2 || page.Messages[0].Parts[0].Text == nil || *page.Messages[0].Parts[0].Text != large || page.Messages[1].Parts[0].Text == nil || *page.Messages[1].Parts[0].Text != large {
		t.Fatal("history lost user or model text")
	}
	var input map[string]string
	if tool := page.ToolCalls["tool"]; tool == nil || json.Unmarshal(tool.Input, &input) != nil || input["content"] != large {
		t.Fatal("history lost tool input")
	}
	local := store.NewLocalConfig(t.TempDir(), nil, true)
	hidden := false
	if _, err := local.SetDisplayPreferences(&hidden, nil); err != nil {
		t.Fatal(err)
	}
	m.deps.Local = local
	if got := m.clientTool(&store.ToolCall{Summary: "existing summary"}); got.Summary != "existing summary" {
		t.Fatal("legacy display preference hid the tool summary")
	}
	progress := map[string]any{"summary": strings.Repeat("<&\n👋", 100_000), "sequence": 2}
	m.notifyToolSummary(s, Outcome{Progress: progress})
	bounded := next("_monkeyai/session/tool_progress")
	if len(bounded.Params) > inlineContentBytes || !strings.Contains(string(bounded.Params), "…") {
		t.Fatal("tool progress exceeded its preview budget")
	}
	if len(progress["summary"].(string)) < 100_000 {
		t.Fatal("preview changed the original event")
	}
	record("in", "event/stream", map[string]any{"session_id": info.ID, "type": "tool_use_summary", "data": map[string]any{"summary": large, "tool_call_ids": []string{"tool"}}})
	m.notifyToolSummary(s, Outcome{ToolSummary: map[string]any{"summary": large, "toolCallIds": []string{"tool"}}})
	next("_monkeyai/session/history_changed")
	page, err = disk.Page(info.ID, store.PageOptions{})
	if err != nil || page.ToolCalls["tool"].Summary != large {
		t.Fatal("history lost the complete tool summary")
	}
	m.notifyClient(s, textChunk("agent_message_chunk", "tail"), nil, false, nil)
	next("session/update")
	registry.SetHistoryRefresh(client, false)
	m.notifyClient(s, textChunk("agent_message_chunk", large), nil, false, nil)
	if message := next("session/update"); len(message.Params) < 2<<20 {
		t.Fatal("unnegotiated content changed")
	}
}
