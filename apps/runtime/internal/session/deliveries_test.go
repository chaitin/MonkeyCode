// [INPUT]: 原始调用事件、真实客户端连接与临时交付文件。
// [OUTPUT]: 验证保存先于通知、来源窗口隔离、参数冲突和首次展示回执。
// [POS]: runtime 交付编排回归；不连接模型。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"encoding/json"
	"github.com/chaitin/MonkeyAI/runtime/internal/delivery"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestPresentFilesPersistsBeforeNotifyingOnlyOriginMayPresent(t *testing.T) {
	profile := t.TempDir()
	disk, err := store.NewStore(profile, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer disk.FlushAll()
	cwd := t.TempDir()
	path := filepath.Join(cwd, "report.pdf")
	_ = os.WriteFile(path, []byte("pdf"), 0600)
	_, err = disk.Create(&store.SessionInfo{ID: "s", Cwd: cwd, Mode: "auto", Status: "running"})
	if err != nil {
		t.Fatal(err)
	}
	registry := NewRegistry(nil)
	owner, wire := testClient(t, registry, nil)
	other, otherWire := testClient(t, registry, nil)
	registry.Watch("s", owner)
	registry.Watch("s", other)
	record := func(direction, method string, params map[string]any) {
		t.Helper()
		raw, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
		if _, err := disk.Record("s", store.EventInput{Direction: direction, Message: raw, QueueMessageID: "input"}); err != nil {
			t.Fatal(err)
		}
	}
	record("out", "session/sendMessage", map[string]any{"session_id": "s", "message": "交付报告"})
	raw, _ := json.Marshal(map[string]any{"items": []any{map[string]any{"target": path}}, "display": "auto"})
	req, hash, err := delivery.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	record("in", "event/stream", map[string]any{"session_id": "s", "type": "tool_call", "data": map[string]any{"id": "call", "name": store.DeliveryToolName, "input": req}})
	info, _ := disk.Live("s")
	live := newLiveSession(info, PhaseRunning)
	live.deliveryOwners = map[string]Client{"input": owner}
	m := &Manager{deps: Deps{Store: disk, Clients: registry}, sessions: map[string]*LiveSession{"s": live}, deliveryEvent: make(chan struct{})}
	meta := delivery.Meta{SessionID: "s", ToolCallID: "call"}
	value, err := m.PresentFiles(context.Background(), "s", meta, req, hash)
	if err != nil {
		t.Fatal(err)
	}
	d := value.(*store.Delivery)
	if d.Presentation.Status != "pending" {
		t.Fatal(d)
	}
	if _, err = os.Stat(filepath.Join(profile, "runtime", "sessions", "s", "deliveries.json")); err != nil {
		t.Fatal("通知前事实未落盘")
	}
	read := func(w *clientTransport) map[string]any {
		t.Helper()
		select {
		case raw := <-w.outgoing:
			var message jsonrpc.Message
			_ = json.Unmarshal(raw, &message)
			var p map[string]any
			_ = json.Unmarshal(message.Params, &p)
			return p
		case <-time.After(time.Second):
			t.Fatal("缺少交付通知")
		}
		return nil
	}
	if read(wire)["present"] != true || read(otherWire)["present"] != false {
		t.Fatal("其他窗口抢到展示")
	}
	if _, err = m.DeliveryResult("s", "call", "dispatched", "", other); err == nil {
		t.Fatal("非发起窗口确认展示")
	}
	if _, err = m.DeliveryResult("s", "call", "dispatched", "", owner); err != nil {
		t.Fatal(err)
	}
	if read(wire)["present"] != false || read(otherWire)["present"] != false {
		t.Fatal("回执更新重放展示")
	}
	before := disk.Sequence("s")
	if _, err = m.PresentFiles(context.Background(), "s", meta, req, hash); err != nil || disk.Sequence("s") != before {
		t.Fatal("同调用重试重复写入", err)
	}
	changed := req
	changed.Explanation = "不同参数"
	encoded, _ := json.Marshal(changed)
	_, changedHash, _ := delivery.Parse(encoded)
	if _, err = m.PresentFiles(context.Background(), "s", meta, changed, changedHash); err == nil {
		t.Fatal("同调用参数冲突未被拒绝")
	}
}
