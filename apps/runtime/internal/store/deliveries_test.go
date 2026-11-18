// [INPUT]: 原始工具事件、独立交付账本与临时会话目录。
// [OUTPUT]: 验证幂等、首次规则、恢复修订、插话归属及持久失败不产生交付。
// [POS]: 不修改既有历史夹具，不向原始日志伪造交付事件。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"bytes"
	"encoding/json"
	"os"
	"reflect"
	"testing"
)

func deliveryFixture(t *testing.T) (*historyFixture, Delivery) {
	f := newHistoryFixture(t)
	f.start("交付报告")
	f.event("tool_call", map[string]any{"id": "present", "name": DeliveryToolName, "input": map[string]any{"items": []any{map[string]any{"target": "/report.pdf"}}}})
	c, err := f.store.DeliveryCall("session", "present")
	if err != nil {
		t.Fatal(err)
	}
	return f, Delivery{ID: "present", ToolCallID: "present", TurnID: c.TurnID, MessageID: c.MessageID, At: 1, Items: []Deliverable{{ID: "report", Target: "/report.pdf", Kind: "file", Index: 0}}, Failed: []DeliveryFailure{}, First: true, Presentation: DeliveryPresentation{Status: "pending"}}
}
func TestDeliveriesPersistWithoutChangingRawEvents(t *testing.T) {
	f, d := deliveryFixture(t)
	raw := f.read("events.jsonl")
	saved, seq, err := f.store.SaveDelivery("session", "hash", d)
	if err != nil {
		t.Fatal(err)
	}
	if !saved.First || seq != saved.Revision || !bytes.Equal(raw, f.read("events.jsonl")) {
		t.Fatal("交付改变了原始日志或修订")
	}
	saved.Items[0].Title = "不能污染缓存"
	old, err := f.store.FindDelivery("session", "present", "hash")
	if err != nil || old.Items[0].Title != "" {
		t.Fatal("幂等结果未隔离")
	}
	if _, err = f.store.FindDelivery("session", "present", "changed"); err == nil {
		t.Fatal("接受了同调用参数冲突")
	}
	f.event("user_message", map[string]any{"source": "steer", "message": "加一页"})
	f.event("tool_call", map[string]any{"id": "again", "name": DeliveryToolName, "input": map[string]any{"items": []any{map[string]any{"target": "/report.pdf"}}}})
	c, err := f.store.DeliveryCall("session", "again")
	if err != nil || c.TurnID != d.TurnID {
		t.Fatal("插话错误地创建了新轮次")
	}
	next := d
	next.ID = "again"
	next.ToolCallID = "again"
	next.MessageID = c.MessageID
	again, _, err := f.store.SaveDelivery("session", "hash2", next)
	if err != nil || again.First || again.Presentation.Status != "skipped" {
		t.Fatal("后续交付重复取得首次展示", err)
	}
	result, _, err := f.store.DeliveryResult("session", "present", "dispatched", "")
	if err != nil {
		t.Fatal(err)
	}
	repeated, _, err := f.store.DeliveryResult("session", "present", "failed", "晚到错误")
	if err != nil || !reflect.DeepEqual(result, repeated) {
		t.Fatal("重复展示回执覆盖首次结果")
	}
	f.finish()
	f.store.Release("session")
	var meta metaFile
	if json.Unmarshal(f.read("meta.json"), &meta) != nil {
		t.Fatal("meta")
	}
	meta.SchemaVersion = 0
	meta.ViewSeq = 0
	encoded, _ := json.Marshal(meta)
	f.write("meta.json", encoded)
	page := f.page(f.open(), PageOptions{})
	if len(page.Deliveries) != 2 || page.Deliveries[0].Presentation.Status != "dispatched" || page.EventSeq < result.Revision {
		t.Fatal("重建后交付或修订丢失", page)
	}
	for _, m := range page.Messages {
		if m.TurnID != d.TurnID {
			t.Fatal("插话消息不属于真实原轮次")
		}
	}
}
func TestDeliveriesFailedPersistenceDoesNotCreateFact(t *testing.T) {
	f, d := deliveryFixture(t)
	if err := os.Mkdir(f.path("deliveries.json"), 0700); err != nil {
		t.Fatal(err)
	}
	// 先完成缺省账本的加载，再模拟目标文件不能替换。
	f.store.mu.Lock()
	f.store.cache["session"].deliveries = []deliveryRecord{}
	f.store.mu.Unlock()
	if _, _, err := f.store.SaveDelivery("session", "hash", d); err == nil {
		t.Fatal("写盘失败却报告交付成功")
	}
	old, err := f.store.FindDelivery("session", "present", "hash")
	if err != nil || old != nil {
		t.Fatal("失败写入污染幂等事实")
	}
}
func TestOrdinaryToolsNeverBecomeDeliveries(t *testing.T) {
	f := newHistoryFixture(t)
	f.start("写文件")
	f.event("tool_call", map[string]any{"id": "write", "name": "Write", "input": map[string]any{"file_path": "/report.pdf", "content": "test"}})
	if _, err := f.store.DeliveryCall("session", "write"); err == nil {
		t.Fatal("普通工具获得交付来源身份")
	}
	if got := f.page(f.store, PageOptions{}); len(got.Deliveries) != 0 {
		t.Fatal("普通工具变成了交付")
	}
}
