// [INPUT]: 依赖真实远程 ACP、审批队列与列表摘要投影。
// [OUTPUT]: 验证待决交互出现在 session/list，且订阅只登记 watcher、不激活会话。
// [POS]: 「等你确认」跨端可见性回归；没打开过会话的端也要能标记。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
)

// listPending 读一次 session/list，返回该会话的 pendingInteraction 字段。
func listPending(t *testing.T, wire *remoteTestTransport, sessionID string) any {
	t.Helper()
	data, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "session/list", "params": map[string]any{}})
	if err != nil {
		t.Fatal(err)
	}
	wire.in <- data
	reply := operationReply(t, wire)
	if reply.Error != nil {
		t.Fatalf("session/list: %+v", reply.Error)
	}
	var page struct {
		Sessions []struct {
			SessionID string         `json:"sessionId"`
			Meta      map[string]any `json:"_meta"`
		} `json:"sessions"`
	}
	if err := json.Unmarshal(reply.Result, &page); err != nil {
		t.Fatalf("session/list: %s %v", reply.Result, err)
	}
	for _, item := range page.Sessions {
		if item.SessionID == sessionID {
			return item.Meta["pendingInteraction"]
		}
	}
	t.Fatalf("session %s missing from list", sessionID)
	return nil
}

// waitListPending 等摘要里的待决状态收敛到期望值（入队与撤销都是异步的）。
func waitListPending(t *testing.T, wire *remoteTestTransport, sessionID string, want any) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		value := listPending(t, wire, sessionID)
		if value == want {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("pending interaction = %v, want %v", value, want)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// observerOf 建一条只读连接，模拟"从没打开过这条会话的另一个端"。
func observerOf(t *testing.T, a *App, authorization *access.Context) (*remoteTestTransport, *jsonrpc.Conn) {
	t.Helper()
	wire := newRemoteTestTransport()
	conn, err := a.ConnectRemote(context.Background(), wire, authorization)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(conn.Close)
	return wire, conn
}

func TestSessionListCarriesPendingInteraction(t *testing.T) {
	a, authorization, _, sessionID, _, _ := queueOperationFixture(t)
	a.registerSessionReads()
	other, _ := observerOf(t, a, authorization)

	if value := listPending(t, other, sessionID); value != nil {
		t.Fatalf("idle session should not report a pending interaction: %v", value)
	}

	question := json.RawMessage(`{"header":"Q","question":"Choose","options":[],"multiSelect":false}`)
	for _, handler := range a.engine.Handlers().Question {
		handler(&engine.QuestionRequest{SessionID: sessionID, RequestID: "pending-question", Questions: []engine.Question{question}})
	}
	waitListPending(t, other, sessionID, "question")

	// 待决消失后摘要必须跟着清空，否则列表会一直挂着一颗假问号。
	for _, handler := range a.engine.Handlers().RequestCancelled {
		handler(engine.RequestCancelled{SessionID: sessionID, RequestID: "pending-question", Reason: "cancelled"})
	}
	waitListPending(t, other, sessionID, nil)
}

func TestSubscribeRegistersWatcherWithoutLoadingSession(t *testing.T) {
	a, authorization, _, sessionID, _, _ := queueOperationFixture(t)
	other, conn := observerOf(t, a, authorization)

	data, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 9, "method": "_monkeyai/session/subscribe", "params": map[string]any{"sessionId": sessionID}})
	other.in <- data
	reply := operationReply(t, other)
	if reply.Error != nil {
		t.Fatalf("subscribe: %+v", reply.Error)
	}
	// 成为 watcher 是收到审批投递的前提
	found := false
	for _, target := range a.clients.Targets(sessionID) {
		if target == conn {
			found = true
		}
	}
	if !found {
		t.Fatal("subscribe did not register the connection as a watcher")
	}
}

func TestSubscribeOfMissingSessionFails(t *testing.T) {
	a, authorization, _, _, _, _ := queueOperationFixture(t)
	other, _ := observerOf(t, a, authorization)
	data, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 3, "method": "_monkeyai/session/subscribe", "params": map[string]any{"sessionId": "no-such-session"}})
	other.in <- data
	if reply := operationReply(t, other); reply.Error == nil {
		t.Fatal("subscribing a missing session should fail")
	}
}
