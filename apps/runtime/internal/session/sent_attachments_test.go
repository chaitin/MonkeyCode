// [INPUT]: 真实发送事件、store 共享投影与 ACP 更新。
// [OUTPUT]: 验证正文与多个资源附件按同一事件顺序发出，空和非法附件不产生伪消息。
// [POS]: session 的发送附件传输回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"encoding/json"
	"path/filepath"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func TestSentAttachmentsKeepAssistantRoleInLegacyReplay(t *testing.T) {
	m, _ := resourcesManager(t, &connectorSource{})
	client, wire := testClient(t, m.deps.Clients, nil)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	created, err := m.NewSession(ctx, t.TempDir(), map[string]any{"model": "fixture"}, client)
	if err != nil {
		t.Fatal(err)
	}
	id := created["sessionId"].(string)
	record := func(method string, params map[string]any) {
		t.Helper()
		data, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "method": method, "params": params})
		if _, err := m.deps.Store.Record(id, store.EventInput{Direction: "in", Message: data}); err != nil {
			t.Fatal(err)
		}
	}
	record("event/stream", map[string]any{"session_id": id, "type": "send_user_message", "data": map[string]any{"message": "查看文件", "attachments": []any{
		map[string]any{"path": filepath.Join(t.TempDir(), "readme.md")},
		map[string]any{"path": filepath.Join(t.TempDir(), "README.md")},
	}}})
	record("turn/stopped", map[string]any{"session_id": id, "stop_reason": "end_turn"})
	if _, err := m.LoadSession(ctx, id, client); err != nil {
		t.Fatal(err)
	}
	for count := 0; count < 2; {
		select {
		case frame := <-wire.outgoing:
			var notification struct {
				Method string `json:"method"`
				Params struct {
					Update struct {
						SessionUpdate string `json:"sessionUpdate"`
						Content       struct {
							Type string `json:"type"`
						} `json:"content"`
					} `json:"update"`
				} `json:"params"`
			}
			if err := json.Unmarshal(frame, &notification); err != nil {
				t.Fatal(err)
			}
			if notification.Method == "session/update" && notification.Params.Update.Content.Type == "resource_link" {
				count++
				if notification.Params.Update.SessionUpdate != "agent_message_chunk" {
					t.Fatal("assistant attachment replayed as a user message")
				}
			}
		case <-ctx.Done():
			t.Fatal("missing replay attachments")
		}
	}
}

func TestSentAttachmentsProduceOrderedResourceChunks(t *testing.T) {
	data := map[string]any{"message": "查看文件", "attachments": []any{
		map[string]any{"path": filepath.Join(t.TempDir(), "readme.md"), "size": 1, "isImage": false},
		map[string]any{"path": filepath.Join(t.TempDir(), "README.md"), "size": 2, "isImage": false},
		nil, map[string]any{"path": ""},
	}}
	parts := store.SentMessageParts(data)
	outcome := translateEngineEvent(&engine.Event{Type: "send_user_message", Data: data}, &eventSession{}, nil)
	if len(outcome.Updates) != 3 || outcome.Updates[0]["content"].(map[string]any)["text"] != "查看文件" {
		t.Fatalf("lost sent message: %#v", outcome)
	}
	for i, update := range outcome.Updates {
		if update["sessionUpdate"] != "agent_message_chunk" {
			t.Fatal("attachment entered another message channel")
		}
		content := update["content"].(map[string]any)
		if i > 0 && (content["type"] != "resource_link" || content["name"] != parts[i].Name || content["uri"] != parts[i].URI) {
			t.Fatalf("live and stored attachment differ: %#v", content)
		}
	}
	for _, data := range []map[string]any{nil, {"attachments": "bad"}, {"attachments": []any{nil, map[string]any{"path": ""}}}} {
		if result := translateEngineEvent(&engine.Event{Type: "send_user_message", Data: data}, &eventSession{}, nil); len(result.Updates) != 0 {
			t.Fatal("empty event created a visible chunk")
		}
	}
}
