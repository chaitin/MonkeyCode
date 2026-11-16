// [INPUT]: 真实历史兼容事件、会话通知转换与客户端连接替身。
// [OUTPUT]: 验证提醒原文实时传递、不记错误、不终止轮次，空提醒被消费而不刷未处理日志。
// [POS]: 历史兼容提醒的会话接入回归；不连接上游模型。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"encoding/json"
	"reflect"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func TestHistoryNoticeTranslation(t *testing.T) {
	message := "部分旧思考未发送，对话和已保存的工具结果仍保留。"
	outcome := translateEngineEvent(&engine.Event{Type: "history_notice", Data: map[string]any{"message": message}}, &eventSession{}, nil)
	want := Outcome{Updates: []Update{historyNoticeUpdate(store.HistoryNoticePart(message))}}
	if !reflect.DeepEqual(outcome, want) {
		t.Fatalf("历史提醒未独立传递：%#v", outcome)
	}
	for _, value := range []any{nil, "", " \n", 12, map[string]any{"message": "无效"}} {
		outcome := translateEngineEvent(&engine.Event{Type: "history_notice", Data: map[string]any{"message": value}}, &eventSession{}, nil)
		if !reflect.DeepEqual(outcome, Outcome{}) {
			t.Fatalf("空或非法提醒产生了通知或未处理日志：%#v", outcome)
		}
	}
}

func TestHistoryNoticeDeliveryDoesNotStopTurn(t *testing.T) {
	disk, err := store.NewStore(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(disk.FlushAll)
	info, err := disk.Create(&store.SessionInfo{ID: "s", Cwd: t.TempDir(), Mode: "auto", Status: "idle"})
	if err != nil {
		t.Fatal(err)
	}
	info, err = disk.Live(info.ID)
	if err != nil {
		t.Fatal(err)
	}
	registry := NewRegistry(nil)
	client, wire := testClient(t, registry, nil)
	registry.Watch(info.ID, client)
	s := &LiveSession{stored: info}
	m := &Manager{deps: Deps{Store: disk, Clients: registry}, sessions: map[string]*LiveSession{info.ID: s}}
	record := func(direction, method string, params any) {
		t.Helper()
		data, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
		if err != nil {
			t.Fatal(err)
		}
		s.lastEvent, err = disk.Record(info.ID, store.EventInput{Direction: direction, Message: data})
		if err != nil {
			t.Fatal(err)
		}
	}
	record("out", "session/sendMessage", map[string]any{"session_id": info.ID, "message": "继续处理"})
	message := "部分旧思考未发送，对话和已保存的工具结果仍保留。"
	ev := &engine.Event{SessionID: info.ID, Type: "history_notice", Data: map[string]any{"message": message}}
	record("in", "event/stream", map[string]any{"session_id": info.ID, "type": ev.Type, "data": ev.Data})
	m.onEngineEvent(ev)
	select {
	case frame := <-wire.outgoing:
		var notification jsonrpc.Message
		if err := json.Unmarshal(frame, &notification); err != nil {
			t.Fatal(err)
		}
		var params struct {
			Update Update `json:"update"`
		}
		if err := json.Unmarshal(notification.Params, &params); err != nil {
			t.Fatal(err)
		}
		if notification.Method != "session/update" || !reflect.DeepEqual(params.Update, historyNoticeUpdate(store.HistoryNoticePart(message))) {
			t.Fatalf("提醒通知不正确：%s", frame)
		}
	case <-time.After(time.Second):
		t.Fatal("缺少历史提醒通知")
	}
	if !disk.HasPending(info.ID) || info.Status != "running" || info.LastError != "" {
		t.Fatal("历史提醒中断了轮次或被记成错误")
	}
}
