// [INPUT]: 真实历史兼容事件、持久历史与版本 7 检查点。
// [OUTPUT]: 验证提醒独立保存、同回复去重、重开与升级恢复保真，轮次外提醒不启动执行。
// [POS]: 历史兼容提醒的持久投影回归；保留原始事件日志。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"bytes"
	"encoding/json"
	"reflect"
	"testing"
)

func TestHistoryNoticesSurviveReopenAndLegacyRecovery(t *testing.T) {
	f := newHistoryFixture(t)
	first := "部分旧思考未发送，对话和已保存的工具结果仍保留。"
	second := "旧压缩状态无法迁移，现根据可读记录继续；缺失部分可能需要补充。"
	f.start("继续")
	f.event("history_notice", map[string]any{"message": first})
	f.event("history_notice", map[string]any{"message": first})
	f.event("model_delta", map[string]any{"text": "继续处理"})
	f.event("history_notice", map[string]any{"message": first})
	f.event("history_notice", map[string]any{"message": second})
	f.event("model_done", map[string]any{"text": "继续处理完成"})
	check := func(page *HistoryPage) {
		t.Helper()
		if page.Session.LastError != "" || len(page.Messages) != 2 {
			t.Fatalf("提醒改变了会话错误或消息数：%#v", page)
		}
		want := []Part{textPart("history_notice", first), textPart("text", "继续处理"), textPart("history_notice", second), textPart("text", "完成")}
		if !reflect.DeepEqual(page.Messages[1].Parts, want) {
			t.Fatalf("提醒、去重或正文对账错误：%#v", page.Messages[1].Parts)
		}
	}
	check(f.page(f.store, PageOptions{}))
	if !f.store.HasPending("session") {
		t.Fatal("提醒结束了正在运行的轮次")
	}
	f.finish()
	f.store.Release("session")
	reopened := f.open()
	check(f.page(reopened, PageOptions{}))
	reopened.Release("session")
	events := f.read("events.jsonl")
	var meta map[string]any
	if err := json.Unmarshal(f.read("meta.json"), &meta); err != nil {
		t.Fatal(err)
	}
	meta["schema_version"] = 7
	var legacy []byte
	for _, line := range bytes.Split(bytes.TrimSpace(f.read("replay.jsonl")), []byte("\n")) {
		var record ReplayRecord
		if err := json.Unmarshal(line, &record); err != nil {
			t.Fatal(err)
		}
		if record.Message != nil {
			var parts []Part
			for _, part := range record.Message.Parts {
				if part.Type != "history_notice" {
					parts = append(parts, part)
				}
			}
			record.Message.Parts = parts
		}
		encoded, err := encodeLine(record)
		if err != nil {
			t.Fatal(err)
		}
		legacy = append(legacy, encoded...)
	}
	f.write("replay.jsonl", legacy)
	meta["replay_bytes"] = len(legacy)
	encoded, err := json.Marshal(meta)
	if err != nil {
		t.Fatal(err)
	}
	f.write("meta.json", encoded)
	check(f.page(f.open(), PageOptions{}))
	if !bytes.Equal(events, f.read("events.jsonl")) {
		t.Fatal("恢复提醒改写了原始事件")
	}
}

func TestStandaloneHistoryNoticeDoesNotStartTurn(t *testing.T) {
	f := newHistoryFixture(t)
	for _, value := range []any{nil, "", " \n", 12} {
		f.event("history_notice", map[string]any{"message": value})
	}
	if len(f.page(f.store, PageOptions{}).Messages) != 0 {
		t.Fatal("空提醒产生了历史记录")
	}
	message := "旧思考已按目标接口转换，未携带原模型的签名或密文。"
	f.event("history_notice", map[string]any{"message": message})
	page := f.page(f.store, PageOptions{})
	if f.store.HasPending("session") || page.Session.Status == "running" || len(page.Messages) != 1 {
		t.Fatalf("轮次外提醒启动了执行：%#v", page)
	}
	if !reflect.DeepEqual(page.Messages[0].Parts, []Part{textPart("history_notice", message)}) {
		t.Fatal("轮次外提醒未保存")
	}
	f.start("继续")
	f.event("history_notice", map[string]any{"message": message})
	if len(f.page(f.store, PageOptions{}).Messages) != 3 {
		t.Fatal("后续轮次的同文提醒被错误丢弃")
	}
}
