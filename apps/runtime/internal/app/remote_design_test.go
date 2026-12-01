// [INPUT]: 依赖真实远程 ACP、持久操作入口、会话存储与隔离引擎。
// [OUTPUT]: 验证远程设计创建和专家切换在产生任务或画布前拒绝，不留下持久操作记录，普通操作保持可用。
// [POS]: 远程设计能力边界回归；不能仅靠界面隐藏入口。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"bytes"
	"encoding/json"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/google/uuid"
)

func TestRemoteDesignMutationsRejectedBeforeChangingSession(t *testing.T) {
	a, _, _, id, wire, _ := queueOperationFixture(t)
	info, err := a.store.Get(id)
	if err != nil {
		t.Fatal(err)
	}
	before, _ := json.Marshal(info)
	count := len(a.store.List())
	cases := []struct {
		name   string
		method string
		params map[string]any
	}{
		{"switch", "_monkeyai/session/expert/set", map[string]any{"sessionId": id, "expertId": "monkeyai-design", "_meta": map[string]any{"expectedRevision": info.ConfigurationRevision}}},
		{"expert-create", "session/new", map[string]any{"cwd": "", "_meta": map[string]any{"operationId": uuid.NewString(), "profile": "monkeyai-design"}}},
		{"canvas-create", "session/new", map[string]any{"cwd": "", "_meta": map[string]any{"operationId": uuid.NewString(), "capabilities": map[string]any{"design": map[string]any{"profile": "default"}}}}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			raw, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": tc.method, "params": tc.params})
			wire.in <- raw
			reply := operationReply(t, wire)
			var reason any
			if reply.Error != nil {
				data, _ := reply.Error.Data.(map[string]any)
				reason = data["reason"]
			}
			if reason != "remote_host_unsupported" {
				t.Fatalf("remote design was not rejected at its boundary: %+v", reply)
			}
			after, err := a.store.Get(id)
			if err != nil {
				t.Fatal(err)
			}
			encoded, _ := json.Marshal(after)
			if !bytes.Equal(before, encoded) || len(a.store.List()) != count {
				t.Fatalf("rejected design request changed the session: %s", encoded)
			}
			if tc.method == "session/new" {
				operationID := tc.params["_meta"].(map[string]any)["operationId"].(string)
				query, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 2, "method": "_monkeyai/operations/get", "params": map[string]any{"operationId": operationID}})
				wire.in <- query
				receipt := operationReply(t, wire)
				if receipt.Error == nil || receipt.Error.Error() != jsonrpc.ResourceNotFound(operationID).Error() {
					t.Fatalf("rejected design creation left a durable operation: %+v", receipt)
				}
			}
		})
	}
	raw, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 2, "method": "session/set_mode", "params": map[string]any{"sessionId": id, "modeId": "plan", "_meta": map[string]any{"expectedRevision": info.ConfigurationRevision}}})
	wire.in <- raw
	if reply := operationReply(t, wire); reply.Error != nil {
		t.Fatalf("ordinary remote configuration stopped working: %+v", reply)
	}
}

func TestRemoteForkChecksInheritedDesignBeforeResolvingHistory(t *testing.T) {
	a, _, _, id, wire, _ := queueOperationFixture(t)
	if _, err := a.store.SetState(id, map[string]any{"expertId": "monkeyai-design"}, false); err != nil {
		t.Fatal(err)
	}
	count := len(a.store.List())
	for _, dest := range []string{"shared", "worktree"} {
		raw, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "session/new", "params": map[string]any{"cwd": "", "_meta": map[string]any{"operationId": uuid.NewString(), "chatFork": map[string]any{"source": id, "answer": "missing", "destination": dest}}}})
		wire.in <- raw
		reply := operationReply(t, wire)
		if reply.Error == nil {
			t.Fatal("未拒绝受限分叉")
		}
		data, _ := reply.Error.Data.(map[string]any)
		if data["reason"] != "remote_host_unsupported" || len(a.store.List()) != count {
			t.Fatalf("unexpected reply: %+v", reply.Error)
		}
	}
}
