// [INPUT]: 依赖实际 ACP、操作日志、会话队列和隔离引擎子进程。
// [OUTPUT]: 验证出队后去重、断线提交、确认丢失以及远程文件路径拒绝。
// [POS]: 消息操作受理的集成测试；同时核对持久记录与引擎实际收到的输入。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"os"
	"reflect"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/operation"
	"github.com/google/uuid"
)

func sendQueueRequest(t *testing.T, wire *remoteTestTransport, input map[string]any) {
	t.Helper()
	data, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "_monkeyai/session/queue", "params": input})
	if err != nil {
		t.Fatal(err)
	}
	wire.in <- data
}

func queueOperationFixture(t *testing.T) (*App, *access.Context, string, string, *remoteTestTransport, *jsonrpc.Conn) {
	t.Helper()
	a, authorization, gate := operationApp(t)
	t.Cleanup(func() { _ = os.WriteFile(gate+".release-message", nil, 0o600) })
	if err := os.WriteFile(gate, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	wire := newRemoteTestTransport()
	conn, err := a.ConnectRemote(context.Background(), wire, authorization)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(conn.Close)
	create, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "session/new", "params": map[string]any{"cwd": "", "_meta": map[string]any{"operationId": uuid.NewString(), "model": "fixture"}}})
	wire.in <- create
	created := operationReply(t, wire)
	if created.Error != nil {
		t.Fatal(created.Error)
	}
	var response struct {
		SessionID string `json:"sessionId"`
	}
	if json.Unmarshal(created.Result, &response) != nil || response.SessionID == "" {
		t.Fatalf("session: %s", created.Result)
	}
	return a, authorization, gate, response.SessionID, wire, conn
}

func waitQueueCondition(t *testing.T, check func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !check() {
		if time.Now().After(deadline) {
			t.Fatal("queue condition did not settle")
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func queueInput(id, action, messageID, operationID string) map[string]any {
	return map[string]any{"sessionId": id, "action": action, "id": messageID, "_meta": map[string]any{"operationId": operationID}}
}

func TestAcceptedMessageRemainsDeduplicatedAfterLeavingQueue(t *testing.T) {
	a, authorization, gate, id, wire, conn := queueOperationFixture(t)
	opID, messageID := uuid.NewString(), uuid.NewString()
	input := queueInput(id, "add", messageID, opID)
	input["text"], input["sendIfIdle"] = "hello-message", true
	sendQueueRequest(t, wire, input)
	waitQueueCondition(t, func() bool {
		record, err := a.operations.Get(authorization.Authority().Identity(), opID)
		queue, queueErr := a.store.Queue(id)
		data, fileErr := os.ReadFile(gate + ".messages")
		return err == nil && record.State == operation.Completed && queueErr == nil && len(queue.Messages) == 0 && fileErr == nil && string(data) == "hello-message\n"
	})
	// 不读取第一次请求的应答，模拟它在网络断开时丢失。
	conn.Close()
	second := newRemoteTestTransport()
	reconnected, err := a.ConnectRemote(context.Background(), second, authorization)
	if err != nil {
		t.Fatal(err)
	}
	defer reconnected.Close()
	sendQueueRequest(t, second, input)
	replayed := operationReply(t, second)
	if replayed.Error != nil {
		t.Fatal(replayed.Error)
	}
	var snapshot struct {
		Queue struct {
			Messages []any `json:"messages"`
		} `json:"queue"`
	}
	if json.Unmarshal(replayed.Result, &snapshot) != nil || len(snapshot.Queue.Messages) != 0 {
		t.Fatalf("retry returned a stale queue: %s", replayed.Result)
	}
	record, err := a.operations.Get(authorization.Authority().Identity(), opID)
	if err != nil || record.State != operation.Completed || record.ClientMessageID != messageID || record.SessionID != id {
		t.Fatalf("lost message mapping: %+v %v", record, err)
	}
	queue, err := a.store.Queue(id)
	if err != nil || len(queue.Messages) != 0 {
		t.Fatalf("retry put the message back in queue: %+v %v", queue, err)
	}
	data, err := os.ReadFile(gate + ".messages")
	if err != nil || string(data) != "hello-message\n" {
		t.Fatalf("engine received duplicate message: %s %v", data, err)
	}
	input["text"] = "changed-message"
	sendQueueRequest(t, second, input)
	if reply := operationReply(t, second); reply.Error == nil || reply.Error.Data.(map[string]any)["reason"] != "idempotency_conflict" {
		t.Fatalf("changed retry: %+v", reply.Error)
	}
}

func TestImmediateMessageSubmissionOutlivesControllerAndDoesNotRepeat(t *testing.T) {
	a, authorization, gate, id, wire, conn := queueOperationFixture(t)
	first := queueInput(id, "add", uuid.NewString(), uuid.NewString())
	first["text"], first["sendIfIdle"] = "running-message", true
	sendQueueRequest(t, wire, first)
	if reply := operationReply(t, wire); reply.Error != nil {
		t.Fatal(reply.Error)
	}
	waitQueueCondition(t, func() bool { queue, err := a.store.Queue(id); return err == nil && len(queue.Messages) == 0 })
	messageID := uuid.NewString()
	queuedOperationID := uuid.NewString()
	queued := queueInput(id, "add", messageID, queuedOperationID)
	queued["text"] = "held-message"
	sendQueueRequest(t, wire, queued)
	if reply := operationReply(t, wire); reply.Error != nil {
		t.Fatal(reply.Error)
	}
	queuedRecord, err := a.operations.Get(authorization.Authority().Identity(), queuedOperationID)
	if err != nil {
		t.Fatal(err)
	}
	var receipt map[string]any
	if json.Unmarshal(queuedRecord.Result, &receipt) != nil || !reflect.DeepEqual(receipt, map[string]any{"sessionId": id, "clientMessageId": messageID, "action": "add"}) {
		t.Fatalf("operation must retain only a small receipt: %s", queuedRecord.Result)
	}
	opID := uuid.NewString()
	immediate := queueInput(id, "sendNow", messageID, opID)
	sendQueueRequest(t, wire, immediate)
	waitQueueCondition(t, func() bool { _, err := os.Stat(gate + ".steers"); return err == nil })
	conn.Close()
	if err := os.WriteFile(gate+".release-message", nil, 0o600); err != nil {
		t.Fatal(err)
	}
	second := newRemoteTestTransport()
	reconnected, err := a.ConnectRemote(context.Background(), second, authorization)
	if err != nil {
		t.Fatal(err)
	}
	defer reconnected.Close()
	sendQueueRequest(t, second, immediate)
	if reply := operationReply(t, second); reply.Error != nil {
		t.Fatal(reply.Error)
	}
	record, err := a.operations.Get(authorization.Authority().Identity(), opID)
	if err != nil || record.State != operation.Completed || record.ClientMessageID != messageID {
		t.Fatalf("submission record: %+v %v", record, err)
	}
	data, err := os.ReadFile(gate + ".steers")
	if err != nil || string(data) != "held-message\n" {
		t.Fatalf("steer repeated: %s %v", data, err)
	}
}

func TestImmediateMessageWithoutAcknowledgementIsNotReplayed(t *testing.T) {
	a, authorization, gate, id, wire, _ := queueOperationFixture(t)
	first := queueInput(id, "add", uuid.NewString(), uuid.NewString())
	first["text"], first["sendIfIdle"] = "running-message", true
	sendQueueRequest(t, wire, first)
	if reply := operationReply(t, wire); reply.Error != nil {
		t.Fatal(reply.Error)
	}
	waitQueueCondition(t, func() bool { queue, err := a.store.Queue(id); return err == nil && len(queue.Messages) == 0 })
	messageID := uuid.NewString()
	queued := queueInput(id, "add", messageID, uuid.NewString())
	queued["text"] = "crash-message"
	sendQueueRequest(t, wire, queued)
	if reply := operationReply(t, wire); reply.Error != nil {
		t.Fatal(reply.Error)
	}
	opID := uuid.NewString()
	input := queueInput(id, "sendNow", messageID, opID)
	for range 2 {
		sendQueueRequest(t, wire, input)
		if reply := operationReply(t, wire); reply.Error == nil || reply.Error.Data.(map[string]any)["reason"] != "outcome_unknown" {
			t.Fatalf("unconfirmed submit: %+v", reply.Error)
		}
	}
	record, err := a.operations.Get(authorization.Authority().Identity(), opID)
	if err != nil || record.State != operation.Unknown || record.ClientMessageID != messageID {
		t.Fatalf("unknown input: %+v %v", record, err)
	}
	data, err := os.ReadFile(gate + ".steers")
	if err != nil || string(data) != "crash-message\n" {
		t.Fatalf("unconfirmed input repeated: %s %v", data, err)
	}
}

func TestRemoteMessageCannotImportAControllerFileOrIgnoreMalformedOperationMetadata(t *testing.T) {
	_, _, gate, id, wire, _ := queueOperationFixture(t)
	for _, fixture := range []struct {
		input  map[string]any
		reason string
	}{
		{map[string]any{"sessionId": id, "action": "add", "id": uuid.NewString(), "text": "file", "attachments": []any{map[string]any{"name": "private", "uri": "file:///private/data"}}}, "remote_upload_required"},
		{map[string]any{"sessionId": id, "action": "add", "id": uuid.NewString(), "text": "invalid", "_meta": "operation-metadata"}, "invalid__meta"},
	} {
		sendQueueRequest(t, wire, fixture.input)
		if reply := operationReply(t, wire); reply.Error == nil || reply.Error.Data.(map[string]any)["reason"] != fixture.reason {
			t.Fatalf("wrong rejection: %+v", reply.Error)
		}
	}
	if _, err := os.Stat(gate + ".messages"); !os.IsNotExist(err) {
		t.Fatalf("rejected message reached engine: %v", err)
	}
	prompt, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 2, "method": "session/prompt", "params": map[string]any{"sessionId": id, "prompt": []any{map[string]any{"type": "resource_link", "uri": "file:///private/data", "name": "private"}}}})
	wire.in <- prompt
	if reply := operationReply(t, wire); reply.Error == nil || reply.Error.Data.(map[string]any)["reason"] != "remote_upload_required" {
		t.Fatalf("remote prompt imported a local path: %+v", reply.Error)
	}
}
