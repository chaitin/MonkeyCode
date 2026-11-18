// [INPUT]: 真实交付请求、宿主回执与确认消息。
// [OUTPUT]: 验证协议可持久化，重放不生成额外正文或成果。
// [POS]: 内置 PresentFiles 的会话原始记录回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"bytes"
	"encoding/json"
	"os"
	"reflect"
	"testing"
)

func TestPresentFilesReceiptsKeepRawProtocolWithoutCreatingHistory(t *testing.T) {
	f := newHistoryFixture(t)
	f.turn("原始正文")
	want := f.page(f.store, PageOptions{}).Messages
	f.record("in", "delivery/request", map[string]any{
		"request_id": "request", "tool_call_id": "call",
		"arguments": map[string]any{"items": []any{map[string]any{"target": "/workspace/report.pdf"}}},
	})
	f.record("out", "delivery/respond", map[string]any{
		"request_id": "request", "result": map[string]any{"items": []any{map[string]any{"title": "报告"}}},
	})
	if _, err := f.store.Record("session", EventInput{
		Direction: "in", RequestMethod: "delivery/respond",
		Message: json.RawMessage(`{"jsonrpc":"2.0","id":1,"result":{"status":"ok"}}`),
		At:      "2026-09-08T00:00:02Z",
	}); err != nil {
		t.Fatal(err)
	}
	if got := f.page(f.store, PageOptions{}).Messages; !reflect.DeepEqual(got, want) {
		t.Fatal("交付控制消息改变了对话正文")
	}
	if _, err := os.Stat(f.path("deliveries.json")); !os.IsNotExist(err) {
		t.Fatalf("控制消息不能派生成果账本: %v", err)
	}
	events := f.read("events.jsonl")
	for _, marker := range []string{"delivery/request", "delivery/respond", "requestMethod"} {
		if !bytes.Contains(events, []byte(marker)) {
			t.Fatalf("原始日志缺少 %s", marker)
		}
	}
	f.store.Release("session")
	f.write("replay.jsonl", []byte("{"))
	reopened := f.open()
	if got := f.page(reopened, PageOptions{}).Messages; !reflect.DeepEqual(got, want) {
		t.Fatal("重建时交付控制消息生成了额外正文")
	}
	if !bytes.Equal(events, f.read("events.jsonl")) {
		t.Fatal("重建改写了原始协议")
	}
}
