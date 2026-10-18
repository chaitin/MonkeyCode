// [INPUT]: 依赖实际 ACP、发送确认屏障和条件取消引擎替身。
// [OUTPUT]: 验证准备标识在发送后只指向对应执行，断线重试和旧标识不会误停下一轮。
// [POS]: 持久取消的阶段衔接回归；未确认的执行不能降级取消。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"os"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/operation"
	"github.com/google/uuid"
)

func TestCancelPreparationFollowsConfirmedSubmissionAndKeepsNextExecution(t *testing.T) {
	for _, supported := range []bool{true, false} {
		t.Run(map[bool]string{true: "supported", false: "old-engine"}[supported], func(t *testing.T) { cancelPreparationAfterSubmission(t, supported) })
	}
}

func cancelPreparationAfterSubmission(t *testing.T, supported bool) {
	a, auth, gate := operationAppWithExecution(t, supported)
	if err := os.WriteFile(gate, nil, 0600); err != nil {
		t.Fatal(err)
	}
	open := func() *remoteTestTransport {
		t.Helper()
		wire := newRemoteTestTransport()
		// 保留未消费的通知，避免测试客户端的八帧缓冲阻塞业务状态广播。
		wire.out = make(chan []byte, 128)
		conn, err := a.ConnectRemote(context.Background(), wire, auth)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(conn.Close)
		return wire
	}
	wire, observer, cancelling := open(), open(), open()
	created := uploadRPC(t, wire, "session/new", map[string]any{"cwd": "", "_meta": map[string]any{"operationId": uuid.NewString(), "model": "fixture"}})
	if created.Error != nil {
		t.Fatal(created.Error)
	}
	var session struct {
		ID string `json:"sessionId"`
	}
	if err := json.Unmarshal(created.Result, &session); err != nil {
		t.Fatal(err)
	}
	input := queueInput(session.ID, "add", uuid.NewString(), uuid.NewString())
	input["text"], input["sendIfIdle"] = "held-message", true
	sendQueueRequest(t, wire, input)
	sent := make(chan jsonrpc.Message, 1)
	go func() { sent <- operationReply(t, wire) }()
	var preparation string
	waitQueueCondition(t, func() bool {
		if _, err := os.Stat(gate + ".messages"); err != nil {
			return false
		}
		response := uploadRPC(t, observer, "_monkeyai/session/queue", map[string]any{"sessionId": session.ID, "action": "get"})
		var snapshot struct {
			Queue struct {
				PreparationID string `json:"preparationId"`
			} `json:"queue"`
		}
		_ = json.Unmarshal(response.Result, &snapshot)
		preparation = snapshot.Queue.PreparationID
		return preparation != ""
	})
	operationID := uuid.NewString()
	params := map[string]any{"sessionId": session.ID, "_meta": map[string]any{"operationId": operationID, "preparationId": preparation}}
	request, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 2, "method": "session/cancel", "params": params})
	cancelling.in <- request
	cancelled := make(chan jsonrpc.Message, 1)
	go func() { cancelled <- operationReply(t, cancelling) }()
	waitQueueCondition(t, func() bool {
		record, err := a.operations.Get(auth.Authority().Identity(), operationID)
		return err == nil && record.State == operation.Running
	})
	if _, err := os.Stat(gate + ".cancels"); !os.IsNotExist(err) {
		t.Fatal("cancel guessed the execution before acknowledgement")
	}
	if err := os.WriteFile(gate+".release-message", nil, 0600); err != nil {
		t.Fatal(err)
	}
	receive := func(ch <-chan jsonrpc.Message) jsonrpc.Message {
		t.Helper()
		select {
		case result := <-ch:
			return result
		case <-time.After(5 * time.Second):
			t.Fatal("cancellation response timed out")
			return jsonrpc.Message{}
		}
	}
	if reply := receive(sent); reply.Error != nil {
		t.Fatal(reply.Error)
	}
	reply := receive(cancelled)
	if !supported {
		if reply.Error == nil || reply.Error.Message != "cancel_execution_unsupported" {
			t.Fatalf("old engine cancellation: %#v", reply.Error)
		}
		if _, err := os.Stat(gate + ".cancel-requests"); !os.IsNotExist(err) {
			t.Fatal("old engine received a fallback cancellation")
		}
		return
	}
	var result struct {
		PreparationID string `json:"preparationId"`
		ExecutionID   string `json:"executionId"`
		Matched       bool   `json:"matched"`
		Stopped       bool   `json:"stopped"`
	}
	if reply.Error != nil || json.Unmarshal(reply.Result, &result) != nil || result.PreparationID != preparation || result.ExecutionID == "" || !result.Matched || !result.Stopped {
		t.Fatalf("preparation cancellation: %s %#v", reply.Result, reply.Error)
	}
	firstExecution := result.ExecutionID
	if repeat := uploadRPC(t, observer, "session/cancel", params); repeat.Error != nil {
		t.Fatal(repeat.Error)
	}
	next := queueInput(session.ID, "add", uuid.NewString(), uuid.NewString())
	next["text"], next["sendIfIdle"] = "next-execution", true
	if response := uploadRPC(t, wire, "_monkeyai/session/queue", next); response.Error != nil {
		t.Fatal(response.Error)
	}
	waitQueueCondition(t, func() bool {
		value, err := a.store.Get(session.ID)
		return err == nil && value.ExecutionID != "" && value.ExecutionID != result.ExecutionID
	})
	params["_meta"] = map[string]any{"operationId": uuid.NewString(), "preparationId": preparation}
	reply = uploadRPC(t, observer, "session/cancel", params)
	if reply.Error != nil || json.Unmarshal(reply.Result, &result) != nil || result.Matched {
		t.Fatalf("stale preparation cancelled next execution: %s %#v", reply.Result, reply.Error)
	}
	data, err := os.ReadFile(gate + ".cancels")
	if err != nil || string(data) != firstExecution+"\n" {
		t.Fatalf("wrong executions cancelled: %s %v", data, err)
	}
	if legacy := uploadRPC(t, observer, "session/cancel", map[string]any{"sessionId": session.ID}); legacy.Error == nil {
		t.Fatal("remote legacy cancel bypassed operation targeting")
	}
	conflict := uploadRPC(t, observer, "session/cancel", map[string]any{"sessionId": session.ID, "_meta": map[string]any{"operationId": uuid.NewString(), "preparationId": preparation, "executionId": uuid.NewString()}})
	if conflict.Error == nil {
		t.Fatal("ambiguous cancellation target accepted")
	}
	if reason, ok := conflict.Error.Data.(map[string]any); !ok || reason["reason"] != "invalid_cancel_target" {
		t.Fatalf("wrong target validation: %#v", conflict.Error)
	}
	if after, _ := os.ReadFile(gate + ".cancels"); string(after) != string(data) {
		t.Fatal("legacy cancel reached engine")
	}
}
