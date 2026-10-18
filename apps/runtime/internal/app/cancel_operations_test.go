// [INPUT]: 依赖实际 ACP、操作日志、执行标识投影与条件取消引擎替身。
// [OUTPUT]: 验证旧标识不停止新执行，相同取消操作只调用引擎一次。
// [POS]: runtime 取消接入回归；引擎原子校验另由引擎仓库测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"os"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/operation"
	"github.com/google/uuid"
)

func TestPersistentCancelBindsExecutionAndDoesNotRepeat(t *testing.T) {
	a, authorization, gate := operationAppWithExecution(t, true)
	if err := os.WriteFile(gate, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	wire := newRemoteTestTransport()
	conn, err := a.ConnectRemote(context.Background(), wire, authorization)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	call := func(method string, params any) {
		data, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 71, "method": method, "params": params})
		wire.in <- data
	}
	call("session/new", map[string]any{"cwd": "", "_meta": map[string]any{"operationId": uuid.NewString(), "model": "fixture"}})
	created := operationReply(t, wire)
	if created.Error != nil {
		t.Fatal(created.Error)
	}
	var session struct {
		ID string `json:"sessionId"`
	}
	if json.Unmarshal(created.Result, &session) != nil || session.ID == "" {
		t.Fatal(string(created.Result))
	}
	sendQueueRequest(t, wire, map[string]any{"sessionId": session.ID, "action": "add", "id": uuid.NewString(), "text": "running", "sendIfIdle": true})
	if reply := operationReply(t, wire); reply.Error != nil {
		t.Fatal(reply.Error)
	}
	var executionID string
	waitQueueCondition(t, func() bool {
		value, err := a.store.Get(session.ID)
		if err == nil && value != nil {
			executionID = value.ExecutionID
		}
		return executionID != ""
	})
	call("session/cancel", map[string]any{"sessionId": session.ID, "_meta": map[string]any{"operationId": uuid.NewString(), "executionId": uuid.NewString()}})
	stale := operationReply(t, wire)
	var result struct {
		Matched bool `json:"matched"`
	}
	if stale.Error != nil || json.Unmarshal(stale.Result, &result) != nil || result.Matched {
		t.Fatalf("stale cancellation: %s %+v", stale.Result, stale.Error)
	}
	if _, err := os.Stat(gate + ".cancels"); !os.IsNotExist(err) {
		t.Fatal("stale request reached engine")
	}
	id := uuid.NewString()
	params := map[string]any{"sessionId": session.ID, "_meta": map[string]any{"operationId": id, "executionId": executionID}}
	for range 2 {
		call("session/cancel", params)
		if reply := operationReply(t, wire); reply.Error != nil {
			t.Fatal(reply.Error)
		}
	}
	data, err := os.ReadFile(gate + ".cancels")
	if err != nil || string(data) != executionID+"\n" {
		t.Fatalf("cancel repeated: %s %v", data, err)
	}
	record, err := a.operations.Get(authorization.Authority().Identity(), id)
	if err != nil || record.State != operation.Completed {
		t.Fatalf("receipt: %+v %v", record, err)
	}
}
