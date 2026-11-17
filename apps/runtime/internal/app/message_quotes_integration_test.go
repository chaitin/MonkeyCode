// [INPUT]: 依赖真实 ACP、操作日志、引用来源与隔离引擎。
// [OUTPUT]: 验证普通发送和运行中插入使用相同引用封装，队列编辑区分省略与移除。
// [POS]: 引用从客户端到引擎的独立集成回归。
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

func TestQuotePromptSteerAndQueueEditingUseSameSnapshot(t *testing.T) {
	a, _, gate, id, wire, _ := queueOperationFixture(t)
	at := time.Now().UTC().Format(time.RFC3339Nano)
	record := func(direction, method string, params map[string]any) {
		t.Helper()
		params["session_id"] = id
		raw, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
		if _, err := a.store.Record(id, store.EventInput{Direction: direction, Message: raw, At: at}); err != nil {
			t.Fatal(err)
		}
	}
	record("out", "session/sendMessage", map[string]any{"message": "来源正文"})
	record("in", "turn/stopped", map[string]any{"stop_reason": "end_turn"})
	page, err := a.store.Page(id, store.PageOptions{})
	if err != nil || len(page.Messages) == 0 {
		t.Fatalf("source: %+v %v", page, err)
	}
	source := page.Messages[0]
	quote := &store.MessageQuote{SessionID: id, MessageID: source.ID, Role: source.Role, At: source.At, Text: "来源正文"}
	send := func(input map[string]any) {
		t.Helper()
		if input["action"] == "beginEdit" || input["action"] == "update" {
			delete(input, "_meta")
		}
		sendQueueRequest(t, wire, input)
		if reply := operationReply(t, wire); reply.Error != nil {
			t.Fatalf("RPC failed: %+v data=%+v input=%+v", reply.Error, reply.Error.Data, input)
		}
	}
	first := queueInput(id, "add", uuid.NewString(), uuid.NewString())
	first["text"], first["quote"], first["sendIfIdle"] = "解释引用", quote, true
	send(first)
	waitQueueCondition(t, func() bool {
		data, err := os.ReadFile(gate + ".messages")
		queue, qerr := a.store.Queue(id)
		return err == nil && qerr == nil && len(queue.Messages) == 0 && string(data) == store.QuoteInput("解释引用", quote)+"\n"
	})
	messageID := uuid.NewString()
	second := queueInput(id, "add", messageID, uuid.NewString())
	second["text"], second["quote"] = "排队要求", quote
	send(second)
	editID := uuid.NewString()
	begin := queueInput(id, "beginEdit", messageID, uuid.NewString())
	begin["editId"] = editID
	send(begin)
	update := queueInput(id, "update", messageID, uuid.NewString())
	update["text"], update["editId"] = "改后的要求", editID
	send(update)
	queue, err := a.store.Queue(id)
	if err != nil || len(queue.Messages) != 1 || !reflect.DeepEqual(queue.Messages[0].Quote, quote) {
		t.Fatalf("omitted quote lost: %+v %v", queue, err)
	}
	immediate := queueInput(id, "sendNow", messageID, uuid.NewString())
	send(immediate)
	waitQueueCondition(t, func() bool {
		data, err := os.ReadFile(gate + ".steers")
		return err == nil && string(data) == store.QuoteInput("改后的要求", quote)+"\n"
	})
	thirdID := uuid.NewString()
	third := queueInput(id, "add", thirdID, uuid.NewString())
	third["text"], third["quote"] = "移除引用后的要求", quote
	send(third)
	editID = uuid.NewString()
	begin = queueInput(id, "beginEdit", thirdID, uuid.NewString())
	begin["editId"] = editID
	send(begin)
	update = queueInput(id, "update", thirdID, uuid.NewString())
	update["text"], update["editId"], update["quote"] = "普通要求", editID, nil
	send(update)
	queue, err = a.store.Queue(id)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, message := range queue.Messages {
		if message.ID == thirdID {
			found = true
			if message.Quote != nil || message.Text != "普通要求" {
				t.Fatalf("explicit removal failed: %+v", message)
			}
		}
	}
	if !found {
		t.Fatal("edited message missing")
	}
}
