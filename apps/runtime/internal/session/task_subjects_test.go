// [INPUT]: 真实引擎工具事件、存储、正文观察端及状态详情通道。
// [OUTPUT]: 验证名称变化及时同步，失败和重复结果不通知，超大映射可完整补读。
// [POS]: 任务名称从持久投影到客户端的接线回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func TestTaskSubjectsNotifyWatchingClientsAndDeferLargeMaps(t *testing.T) {
	disk, err := store.NewStore(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(disk.FlushAll)
	if _, err := disk.Create(&store.SessionInfo{ID: "s", Cwd: t.TempDir(), Mode: "auto", Status: "running"}); err != nil {
		t.Fatal(err)
	}
	info, _ := disk.Live("s")
	registry := NewRegistry(nil)
	client, wire := testClient(t, registry, nil)
	_, sidebar := testClient(t, registry, nil)
	registry.SetStateHTTP(client, true)
	registry.Watch("s", client)
	live := &LiveSession{stored: info}
	m := &Manager{deps: Deps{Store: disk, Clients: registry}, sessions: map[string]*LiveSession{"s": live}}
	event := func(kind string, data map[string]any) {
		t.Helper()
		raw, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "method": "event/stream", "params": map[string]any{"session_id": "s", "type": kind, "data": data}})
		if err != nil {
			t.Fatal(err)
		}
		m.onEngineMessage(engine.Exchange{SessionID: "s", Direction: "in", Message: raw})
	}
	read := func() map[string]any {
		t.Helper()
		select {
		case raw := <-wire.outgoing:
			var frame jsonrpc.Message
			var value map[string]any
			if len(raw) > inlineContentBytes || json.Unmarshal(raw, &frame) != nil || frame.Method != "_monkeyai/session/state" || json.Unmarshal(frame.Params, &value) != nil {
				t.Fatal("invalid task name notification")
			}
			return value
		case <-time.After(time.Second):
			t.Fatal("missing task name notification")
			return nil
		}
	}
	event("tool_call", map[string]any{"id": "create", "name": "TaskCreate"})
	result := map[string]any{"id": "create", "content": map[string]any{"task": map[string]any{"id": "task-1", "subject": "检查布局"}}}
	event("tool_result", result)
	notice := read()
	if notice["state"].(map[string]any)["taskSubjects"].(map[string]any)["task-1"] != "检查布局" {
		t.Fatal("missing projected task name")
	}
	event("tool_result", result)
	event("tool_call", map[string]any{"id": "failed", "name": "TaskUpdate", "input": map[string]any{"task_id": "task-1", "subject": "不能采纳"}})
	event("tool_result", map[string]any{"id": "failed", "content": "Error: task not found"})
	select {
	case raw := <-wire.outgoing:
		t.Fatalf("duplicate or failed result emitted names: %s", raw)
	default:
	}
	large := strings.Repeat("任务名称", 100_000)
	event("tool_call", map[string]any{"id": "rename", "name": "TaskUpdate", "input": map[string]any{"task_id": "task-1", "subject": large}})
	event("tool_result", map[string]any{"id": "rename", "content": "Updated task task-1: [subject]"})
	notice = read()
	deferred, ok := notice["stateDeferred"].([]any)
	if !ok || len(deferred) != 1 || deferred[0] != "taskSubjects" || len(notice["state"].(map[string]any)) != 0 {
		t.Fatal("large task names were not deferred")
	}
	details, err := m.StateDetails(context.Background(), "s")
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := jsonrpc.Encode(details)
	var decoded map[string]any
	if json.Unmarshal(raw, &decoded) != nil || decoded["state"].(map[string]any)["taskSubjects"].(map[string]any)["task-1"] != large {
		t.Fatal("deferred task name was truncated")
	}
	select {
	case raw := <-sidebar.outgoing:
		t.Fatalf("sidebar received task name details: %.200s", raw)
	default:
	}
}
