// [INPUT]: 依赖实际 ACP、持久队列、隔离引擎和 HTTP 历史入口。
// [OUTPUT]: 验证大输入确认后只通知历史修订，并可读取原文，控制连接保持可用。
// [POS]: 远程正文协商到引擎输入的集成回归；本机不能误启用远程刷新。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
)

func TestLargeAcceptedInputRefreshesHistoryWithoutClosingRemoteControl(t *testing.T) {
	a, auth, gate, id, wire, conn := queueOperationFixture(t)
	a.registerSessionReads()
	conn.Close()
	wire = newRemoteTestTransport()
	conn, err := a.ConnectRemote(context.Background(), wire, auth)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(conn.Close)
	meta := map[string]any{"historyHTTP": true, "historyRefresh": true, "queueHTTP": true, "messageSnapshots": true}
	params := map[string]any{"protocolVersion": 1, "clientCapabilities": map[string]any{"_meta": meta}}
	fileProjectionRPC(t, wire, "initialize", params)
	if !a.clients.HistoryRefresh(conn) {
		t.Fatal("remote refresh not negotiated")
	}
	large := strings.Repeat("输入👋", 300_000)
	if _, err := a.store.SetQueue(id, store.SessionQueue{Paused: true, Messages: []store.QueuedMessage{{ID: "big", Text: large}}}); err != nil {
		t.Fatal(err)
	}
	// 竞态检测会放大多次 JSON 编码和引擎往返成本；只延长夹具等待。
	_, notifications := fileProjectionRPC(t, wire, "_monkeyai/session/queue", map[string]any{"sessionId": id, "action": "sendNow", "id": "big", "_meta": map[string]any{"operationId": uuid.NewString()}}, 20*time.Second)
	found := false
	for _, notification := range notifications {
		if notification.Method == "_monkeyai/session/history_changed" {
			found = true
			var change map[string]any
			if json.Unmarshal(notification.Params, &change) != nil || change["queueMessageId"] != "big" || change["messageId"] == "" || change["steer"] != false {
				t.Fatal("large input lost its submission identity")
			}
		}
		if len(notification.Params) > 64<<10 {
			t.Fatal("large content used the control connection")
		}
	}
	if !found {
		t.Fatal("accepted input missing refresh notification")
	}
	input, err := os.ReadFile(gate + ".messages")
	if err != nil || string(input) != large+"\n" {
		t.Fatal("engine did not receive complete input")
	}
	body, _ := json.Marshal(map[string]any{"method": "_monkeyai/session/messages", "params": map[string]any{"sessionId": id}})
	w := readSessionHTTP(a, auth, string(body))
	if w.Code != http.StatusOK || !bytes.Contains(w.Body.Bytes(), []byte(large)) {
		t.Fatal("accepted input not readable from history")
	}
	fileProjectionRPC(t, wire, "session/list", map[string]any{})
	local := newRemoteTestTransport()
	localConn := a.Connect(context.Background(), local, true)
	t.Cleanup(localConn.Close)
	fileProjectionRPC(t, local, "initialize", params)
	if a.clients.HistoryRefresh(localConn) {
		t.Fatal("local connection changed its notification format")
	}
}
