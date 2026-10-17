// [INPUT]: 依赖真实 ACP、访问租约、旧格式历史与队列文件。
// [OUTPUT]: 验证远程分页、回放和队列通知的文件身份及本机兼容。
// [POS]: 文件出站投影的应用回归；核对持久字节，不以新建会话代替旧会话。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func fileProjectionRPC(t *testing.T, wire *remoteTestTransport, method string, params any, wait ...time.Duration) (jsonrpc.Message, []jsonrpc.Message) {
	t.Helper()
	data, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
	if err != nil {
		t.Fatal(err)
	}
	wire.in <- data
	timeout := 5 * time.Second
	if len(wait) > 0 {
		timeout = wait[0]
	}
	deadline := time.NewTimer(timeout)
	defer deadline.Stop()
	var notifications []jsonrpc.Message
	for {
		select {
		case data := <-wire.out:
			var message jsonrpc.Message
			if err := json.Unmarshal(data, &message); err != nil {
				t.Fatal(err)
			}
			if message.Method != "" {
				notifications = append(notifications, message)
				continue
			}
			if message.Error != nil {
				t.Fatal(message.Error)
			}
			return message, notifications
		case <-deadline.C:
			t.Fatal("file projection RPC timed out")
		}
	}
}

func projectedRefs(t *testing.T, data []byte) []device.FileRef {
	t.Helper()
	var value any
	if err := json.Unmarshal(data, &value); err != nil {
		t.Fatal(err)
	}
	var refs []device.FileRef
	var visit func(any)
	visit = func(value any) {
		switch item := value.(type) {
		case map[string]any:
			for key, child := range item {
				if key == "fileRef" {
					encoded, _ := json.Marshal(child)
					ref, err := device.ParseFileRef(encoded)
					if err != nil {
						t.Fatalf("invalid file reference: %s %v", encoded, err)
					}
					refs = append(refs, ref)
				} else {
					visit(child)
				}
			}
		case []any:
			for _, child := range item {
				visit(child)
			}
		}
	}
	visit(value)
	return refs
}

func TestRemoteOldHistoryAndQueueProjectFileIdentityWithoutRewritingStorage(t *testing.T) {
	a, auth, wire, sessionID := uploadApp(t, access.SessionRead, access.SessionControl)
	a.registerSessionReads()
	// 远程方法表在建连时固定；注册完读取路由后再建立测试连接。
	_ = wire.Close()
	wire = newRemoteTestTransport()
	remote, err := a.ConnectRemote(context.Background(), wire, auth)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(remote.Close)
	info, err := a.store.Get(sessionID)
	if err != nil {
		t.Fatal(err)
	}
	path := ".monkeyai/uploads/attachment-old/photo.png"
	message, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "session/sendMessage", "params": map[string]any{"session_id": sessionID, "message": "Old message\n[图片] " + path + "\t\"photo.png\""}})
	if _, err := a.store.Record(sessionID, store.EventInput{Direction: "out", Message: message}); err != nil {
		t.Fatal(err)
	}
	changes := []store.FileChange{{Path: filepath.Join(info.Cwd, filepath.FromSlash(path)), Operation: "created", ToolCallID: "tool", MessageID: "message"}, {Path: filepath.Join(t.TempDir(), "outside.txt"), Operation: "updated", ToolCallID: "external", MessageID: "message"}}
	if _, err := a.sessions.SetState(sessionID, store.StatePatch{"files": changes}, false); err != nil {
		t.Fatal(err)
	}
	if _, err := a.store.SetQueue(sessionID, store.SessionQueue{Paused: true, Messages: []store.QueuedMessage{{ID: "queued", Text: "later", Attachments: []store.QueuedAttachment{{Name: "photo.png", Path: path, IsImage: true}}}}}); err != nil {
		t.Fatal(err)
	}
	a.store.FlushAll()
	dir := filepath.Join(a.opts.ProfileDir, "runtime", "sessions", sessionID)
	before := map[string][]byte{}
	for _, name := range []string{"meta.json", "replay.jsonl", "queue.json"} {
		before[name], err = os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
	}
	check := func(raw []byte, count int) {
		t.Helper()
		refs := projectedRefs(t, raw)
		if len(refs) != count {
			t.Fatalf("want %d references, got %d: %s", count, len(refs), raw)
		}
		for _, ref := range refs {
			if ref.Identity != auth.Authority().Identity() || ref.SessionID != sessionID || ref.Path != path {
				t.Fatalf("wrong file identity: %+v", ref)
			}
		}
	}
	page, _ := fileProjectionRPC(t, wire, "_monkeyai/session/messages", map[string]any{"sessionId": sessionID})
	check(page.Result, 2)
	queue, notifications := fileProjectionRPC(t, wire, "_monkeyai/session/queue", map[string]any{"sessionId": sessionID, "action": "get"})
	check(queue.Result, 1)
	found := false
	for _, notification := range notifications {
		if notification.Method == "_monkeyai/session/state" && bytes.Contains(notification.Params, []byte(`"queue"`)) {
			check(notification.Params, 1)
			found = true
		}
	}
	if !found {
		t.Fatal("queue notification missing")
	}
	local := newRemoteTestTransport()
	conn := a.Connect(context.Background(), local, true)
	t.Cleanup(conn.Close)
	page, _ = fileProjectionRPC(t, local, "_monkeyai/session/messages", map[string]any{"sessionId": sessionID})
	check(page.Result, 0)
	queue, _ = fileProjectionRPC(t, local, "_monkeyai/session/queue", map[string]any{"sessionId": sessionID, "action": "get"})
	check(queue.Result, 0)
	a.store.FlushAll()
	for name, original := range before {
		current, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil || !bytes.Equal(original, current) {
			t.Fatalf("remote projection changed %s: %v", name, err)
		}
	}
	conn.Close()
	<-conn.Closed()
	for _, snapshots := range []bool{true, false} {
		fileProjectionRPC(t, wire, "initialize", map[string]any{"protocolVersion": 1, "clientCapabilities": map[string]any{"_meta": map[string]any{"messageSnapshots": snapshots}}})
		_, notifications = fileProjectionRPC(t, wire, "session/load", map[string]any{"sessionId": sessionID, "cwd": info.Cwd, "mcpServers": []any{}})
		count := 0
		for _, notification := range notifications {
			if notification.Method == "_monkeyai/session/message" || notification.Method == "session/update" {
				count += len(projectedRefs(t, notification.Params))
			}
		}
		if count != 1 {
			t.Fatalf("snapshot mode %v: expected one replay file, got %d", snapshots, count)
		}
	}
}
