// [INPUT]: 真实队列 ACP、两个独立选段与隔离引擎。
// [OUTPUT]: 验证多段普通发送、编辑省略保留与空数组清空、插话封装和来源边界。
// [POS]: 多段引用端到端独立回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"encoding/json"
	"os"
	"reflect"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
)

func TestMultipleQuotePromptSteerAndEditing(t *testing.T) {
	a, _, gate, id, wire, _ := queueOperationFixture(t)
	for _, event := range []struct {
		direction, method string
		params            map[string]any
	}{
		{"out", "session/sendMessage", map[string]any{"message": "来源正文第一段和第二段"}},
		{"in", "turn/stopped", map[string]any{"stop_reason": "end_turn"}},
	} {
		event.params["session_id"] = id
		raw, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": event.method, "params": event.params})
		if _, err := a.store.Record(id, store.EventInput{Direction: event.direction, Message: raw, At: time.Now().UTC().Format(time.RFC3339Nano)}); err != nil {
			t.Fatal(err)
		}
	}
	page, err := a.store.Page(id, store.PageOptions{})
	if err != nil || len(page.Messages) == 0 {
		t.Fatalf("source: %+v %v", page, err)
	}
	source := page.Messages[0]
	quotes := []*store.MessageQuote{
		{SessionID: id, MessageID: source.ID, Role: source.Role, At: source.At, Text: "第一段", Selection: &store.QuoteSelection{Start: 4, End: 7}},
		{SessionID: id, MessageID: source.ID, Role: source.Role, At: source.At, Text: "第二段", Selection: &store.QuoteSelection{Start: 8, End: 11}},
	}
	send := func(input map[string]any) {
		t.Helper()
		if input["action"] == "beginEdit" || input["action"] == "update" {
			delete(input, "_meta")
		}
		sendQueueRequest(t, wire, input)
		if reply := operationReply(t, wire); reply.Error != nil {
			t.Fatalf("RPC: %+v input=%+v", reply.Error, input)
		}
	}
	bad := queueInput(id, "add", uuid.NewString(), uuid.NewString())
	missing := *quotes[1]
	missing.MessageID = "missing"
	bad["text"], bad["quotes"] = "不得发送", []*store.MessageQuote{quotes[0], &missing}
	sendQueueRequest(t, wire, bad)
	if reply := operationReply(t, wire); reply.Error == nil {
		t.Fatal("missing second source accepted")
	}
	first := queueInput(id, "add", uuid.NewString(), uuid.NewString())
	first["text"], first["quotes"], first["sendIfIdle"] = "比较两段", quotes, true
	send(first)
	waitQueueCondition(t, func() bool {
		data, err := os.ReadFile(gate + ".messages")
		queue, qerr := a.store.Queue(id)
		return err == nil && qerr == nil && len(queue.Messages) == 0 && string(data) == store.QuotesInput("比较两段", quotes)+"\n"
	})
	messageID := uuid.NewString()
	second := queueInput(id, "add", messageID, uuid.NewString())
	second["text"], second["quotes"] = "排队比较", quotes
	send(second)
	editID := uuid.NewString()
	begin := queueInput(id, "beginEdit", messageID, uuid.NewString())
	begin["editId"] = editID
	send(begin)
	update := queueInput(id, "update", messageID, uuid.NewString())
	update["text"], update["editId"] = "修改后比较", editID
	send(update)
	queue, err := a.store.Queue(id)
	if err != nil || len(queue.Messages) != 1 || !reflect.DeepEqual(queue.Messages[0].Quotes, quotes) {
		t.Fatalf("omitted quotes lost: %+v %v", queue, err)
	}
	send(begin)
	clear := queueInput(id, "update", messageID, uuid.NewString())
	clear["text"], clear["editId"], clear["quotes"] = "临时清空", editID, []any{}
	send(clear)
	queue, err = a.store.Queue(id)
	if err != nil || len(queue.Messages) != 1 || len(store.MessageQuotes(queue.Messages[0].Quote, queue.Messages[0].Quotes)) != 0 {
		t.Fatalf("empty quotes did not clear: %+v %v", queue, err)
	}
	send(begin)
	update["quotes"] = quotes
	send(update)
	send(queueInput(id, "sendNow", messageID, uuid.NewString()))
	waitQueueCondition(t, func() bool {
		data, err := os.ReadFile(gate + ".steers")
		return err == nil && string(data) == store.QuotesInput("修改后比较", quotes)+"\n"
	})
}
