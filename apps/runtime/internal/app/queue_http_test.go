// [INPUT]: 依赖实际 ACP、持久队列、操作记录与 HTTP 正文入口。
// [OUTPUT]: 验证大队列只发送小回执，数据读取不广播、不变更队列。
// [POS]: 队列控制与正文分离的应用回归，保留本机响应和操作去重。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
)

func TestRemoteQueueHTTPKeepsLargeSnapshotsOffControlConnection(t *testing.T) {
	a, auth, wire, id := uploadApp(t, access.SessionRead, access.SessionControl)
	a.registerSessionReads()
	_ = wire.Close()
	wire = newRemoteTestTransport()
	conn, err := a.ConnectRemote(context.Background(), wire, auth)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(conn.Close)
	text := strings.Repeat("正文", 500_000)
	if _, err := a.store.SetQueue(id, store.SessionQueue{Paused: true, Messages: []store.QueuedMessage{{ID: "old", Text: text, Attachments: []store.QueuedAttachment{{Name: "a.txt", Path: "a.txt"}}}}}); err != nil {
		t.Fatal(err)
	}
	initialized, _ := fileProjectionRPC(t, wire, "initialize", map[string]any{"protocolVersion": 1, "clientCapabilities": map[string]any{"_meta": map[string]any{"queueHTTP": true}}})
	if !bytes.Contains(initialized.Result, []byte(`"queue":true`)) {
		t.Fatal("queue capability missing")
	}
	response, notifications := fileProjectionRPC(t, wire, "_monkeyai/session/queue", map[string]any{"sessionId": id, "action": "get"})
	if len(response.Result) > 1024 || !bytes.Contains(response.Result, []byte(`"queueChanged":true`)) {
		t.Fatal("queue body remained in reply")
	}
	found := false
	for _, notification := range notifications {
		if bytes.Contains(notification.Params, []byte(`"queueChanged":true`)) {
			found = true
		}
		if len(notification.Params) > 4096 {
			t.Fatal("queue body remained in notification")
		}
	}
	if !found {
		t.Fatal("queue revision notification missing")
	}
	read := func() []byte {
		t.Helper()
		body, _ := json.Marshal(map[string]any{"method": "_monkeyai/session/queue", "params": map[string]any{"sessionId": id, "action": "get"}})
		w := readSessionHTTP(a, auth, string(body))
		if w.Code != http.StatusOK || !bytes.Contains(w.Body.Bytes(), []byte(text)) {
			t.Fatalf("missing queue text: %d, %d bytes", w.Code, w.Body.Len())
		}
		refs := projectedRefs(t, w.Body.Bytes())
		if len(refs) != 1 || refs[0].Identity != auth.Authority().Identity() || refs[0].SessionID != id {
			t.Fatal("queue lost file identity")
		}
		select {
		case notification := <-wire.out:
			t.Fatalf("HTTP read broadcast: %.150s", notification)
		default:
		}
		return w.Body.Bytes()
	}
	read()
	operationID := uuid.NewString()
	input := map[string]any{"sessionId": id, "action": "add", "id": "added", "text": "next", "_meta": map[string]any{"operationId": operationID}}
	for i := 0; i < 2; i++ {
		response, _ := fileProjectionRPC(t, wire, "_monkeyai/session/queue", input)
		if len(response.Result) > 1024 || !bytes.Contains(response.Result, []byte(`"queueChanged":true`)) {
			t.Fatal("write reply contains full queue")
		}
	}
	if !bytes.Contains(read(), []byte(`"text":"next"`)) {
		t.Fatal("accepted message not readable")
	}
	queue, err := a.store.Queue(id)
	if err != nil || len(queue.Messages) != 2 {
		t.Fatal("operation duplicated or lost")
	}
	invalid, _ := json.Marshal(map[string]any{"method": "_monkeyai/session/queue", "params": input})
	if w := readSessionHTTP(a, auth, string(invalid)); w.Code == http.StatusOK {
		t.Fatal("HTTP read route executed queue write")
	}
	local := newRemoteTestTransport()
	localConn := a.Connect(context.Background(), local, true)
	t.Cleanup(localConn.Close)
	fileProjectionRPC(t, local, "initialize", map[string]any{"protocolVersion": 1, "clientCapabilities": map[string]any{"_meta": map[string]any{"queueHTTP": true}}})
	full, _ := fileProjectionRPC(t, local, "_monkeyai/session/queue", map[string]any{"sessionId": id, "action": "get"})
	if !bytes.Contains(full.Result, []byte(text)) {
		t.Fatal("local queue response changed")
	}
}
