package app

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
)

func TestFileSelectionQueueUsesVerifiedExcerpt(t *testing.T) {
	a, auth, gate := operationAppWithScopes(t, false, access.FilesRead, access.SessionRead, access.SessionControl)
	if err := os.WriteFile(gate, nil, 0600); err != nil {
		t.Fatal(err)
	}
	wire := newRemoteTestTransport()
	conn, err := a.ConnectRemote(context.Background(), wire, auth)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	raw, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "session/new", "params": map[string]any{"cwd": "", "_meta": map[string]any{"operationId": uuid.NewString(), "model": "fixture"}}})
	wire.in <- raw
	reply := operationReply(t, wire)
	var created struct{ SessionID string }
	if reply.Error != nil || json.Unmarshal(reply.Result, &created) != nil || created.SessionID == "" {
		t.Fatalf("create: %+v", reply)
	}
	id := created.SessionID
	info, err := a.store.Get(id)
	if err != nil {
		t.Fatal(err)
	}
	const filename = "style.txt"
	selected := strings.Repeat("文", 5000) + "\r\n尾"
	content := "😀" + selected + "不要包含"
	path := filepath.Join(info.Cwd, filename)
	write := func(s string) {
		t.Helper()
		if err := os.WriteFile(path, []byte(s), 0600); err != nil {
			t.Fatal(err)
		}
	}
	short := "#35432f"
	selections := []store.SourceSelection{{Path: "index.html", StartLine: 10, StartColumn: 4, EndLine: 10, EndColumn: 11, Text: &short}, {Path: filename, StartLine: 1, StartColumn: 2, EndLine: 2, EndColumn: 2, SHA256: fmt.Sprintf("%x", sha256.Sum256([]byte(content)))}}
	add := func(wantOK bool) {
		t.Helper()
		p := queueInput(id, "add", uuid.NewString(), uuid.NewString())
		p["text"] = "说明"
		p["fileSelections"] = selections
		sendQueueRequest(t, wire, p)
		r := operationReply(t, wire)
		if (r.Error == nil) != wantOK {
			t.Fatalf("queue: %+v", r)
		}
	}
	write(content + "变更")
	add(false)
	q, err := a.store.Queue(id)
	if err != nil || len(q.Messages) != 0 {
		t.Fatal(q, err)
	}
	write(content)
	// 空队列会自动恢复；保留一个排队项，在核对快照后手动发出新消息。
	q.Paused = true
	q.Messages = []store.QueuedMessage{{ID: "waiting", Text: "排队中", Attachments: []store.QueuedAttachment{}}}
	if _, err := a.store.SetQueue(id, q); err != nil {
		t.Fatal(err)
	}
	add(true)
	write("排队后已改变")
	q, err = a.store.Queue(id)
	if err != nil || len(q.Messages) != 2 {
		t.Fatal(q, err)
	}
	m := q.Messages[1]
	if len(m.Attachments) != 2 || m.Text != "说明" {
		t.Fatal(m)
	}
	for i, want := range []string{short, selected} {
		data, err := os.ReadFile(filepath.Join(info.Cwd, filepath.FromSlash(m.Attachments[i].Path)))
		if err != nil || string(data) != want || !reflect.DeepEqual(m.Attachments[i].FileSelection, &selections[i]) {
			t.Fatal("附件不是原选段", i, err)
		}
	}
	sendQueueRequest(t, wire, queueInput(id, "sendNow", m.ID, uuid.NewString()))
	if reply := operationReply(t, wire); reply.Error != nil {
		t.Fatal(reply.Error)
	}
	waitQueueCondition(t, func() bool {
		engineText, err := os.ReadFile(gate + ".messages")
		if err != nil || !strings.Contains(string(engineText), short) || !strings.Contains(string(engineText), m.Attachments[1].Path) || !strings.Contains(string(engineText), selections[1].SHA256) {
			return false
		}
		page, err := a.store.Page(id, store.PageOptions{})
		if err != nil {
			return false
		}
		for _, user := range page.Messages {
			if user.QueueMessageID != m.ID || user.Role != "user" {
				continue
			}
			p := user.Parts
			return len(p) == 3 && p[0].Text != nil && *p[0].Text == m.Text && reflect.DeepEqual(p[1].FileSelection, &selections[0]) && reflect.DeepEqual(p[2].FileSelection, &selections[1])
		}
		return false
	})
}
