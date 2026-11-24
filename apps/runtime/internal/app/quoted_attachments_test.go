package app

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
)

func TestQuoteFileRequiresRemoteReadScope(t *testing.T) {
	a, auth, _ := operationApp(t)
	ctx, cancel := auth.Attach(context.Background())
	defer cancel()
	q := &store.MessageQuote{Attachments: []store.QuoteAttachment{{Index: 0, Name: "a"}}}
	if _, err := a.queueUploadTarget(ctx, session.QueueRequest{Quote: q}); err == nil {
		t.Fatal("control alone must not authorize file references")
	}
}

func TestQuoteOriginalFileAcrossQueueAndSteer(t *testing.T) {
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
	create, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "session/new", "params": map[string]any{"cwd": "", "_meta": map[string]any{"operationId": uuid.NewString(), "model": "fixture"}}})
	wire.in <- create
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
	rel := ".monkeyai/uploads/attachment-source/"
	dir := filepath.Join(info.Cwd, filepath.FromSlash(rel))
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	for _, file := range []string{"1-a.png", "2-a.png"} {
		if err := os.WriteFile(filepath.Join(dir, file), []byte("not sent as content"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	record := func(direction, method string, params map[string]any) {
		t.Helper()
		params["session_id"] = id
		raw, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
		if _, err := a.store.Record(id, store.EventInput{At: time.Now().UTC().Format(time.RFC3339Nano), Direction: direction, Message: raw}); err != nil {
			t.Fatal(err)
		}
	}
	record("out", "session/sendMessage", map[string]any{"message": "[图片] " + rel + "1-a.png\t\"同名.png\"\n[图片] " + rel + "2-a.png\t\"同名.png\""})
	record("in", "turn/stopped", map[string]any{"stop_reason": "end_turn"})
	page, err := a.store.Page(id, store.PageOptions{})
	if err != nil || len(page.Messages) == 0 {
		t.Fatal(err)
	}
	src := page.Messages[0]
	q := &store.MessageQuote{SessionID: id, MessageID: src.ID, Role: src.Role, At: src.At, Attachments: []store.QuoteAttachment{{Index: 1, Name: "同名.png"}}}
	call := func(input map[string]any, wantOK bool) {
		t.Helper()
		sendQueueRequest(t, wire, input)
		r := operationReply(t, wire)
		if (r.Error == nil) != wantOK {
			t.Fatalf("unexpected result: %+v", r)
		}
	}
	add := func(send, ok bool) string {
		t.Helper()
		key := uuid.NewString()
		input := queueInput(id, "add", key, uuid.NewString())
		input["text"], input["quote"], input["sendIfIdle"] = "看看附件", q, send
		call(input, ok)
		return key
	}
	check := func(suffix string) {
		t.Helper()
		waitQueueCondition(t, func() bool {
			data, _ := os.ReadFile(gate + suffix)
			return strings.Contains(string(data), "按需读取的原附件路径") && strings.Contains(string(data), "2-a.png") && !strings.Contains(string(data), "1-a.png") && !strings.Contains(string(data), "not sent as content")
		})
	}
	// 老消息不能用第一次盘查的结果冒充原版；确认只绑定这一组字节。
	inspect := func() session.QuoteVersionIssue {
		t.Helper()
		raw, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "_monkeyai/session/quote-files/check", "params": map[string]any{"sessionId": id, "quotes": []*store.MessageQuote{q}}})
		wire.in <- raw
		res := operationReply(t, wire)
		var versions struct{ Issues []session.QuoteVersionIssue }
		if res.Error != nil || json.Unmarshal(res.Result, &versions) != nil || len(versions.Issues) != 1 {
			t.Fatalf("version review: %+v", res)
		}
		return versions.Issues[0]
	}
	add(false, false)
	legacy := inspect()
	if legacy.Status != "unverified" {
		t.Fatal(legacy)
	}
	q.Attachments[0].AcceptedSHA256 = legacy.SHA256
	add(true, true)
	check(".messages")
	waitQueueCondition(t, func() bool { q, e := a.store.Queue(id); return e == nil && len(q.Messages) == 0 })
	next := add(false, true)
	call(queueInput(id, "sendNow", next, uuid.NewString()), true)
	check(".steers")
	queued := add(false, true)
	file := filepath.Join(dir, "2-a.png")
	before, err := os.Stat(file)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(file, []byte("NOT sent as content"), 0600); err != nil {
		t.Fatal(err)
	}
	if err = os.Chtimes(file, before.ModTime(), before.ModTime()); err != nil {
		t.Fatal(err)
	}
	call(queueInput(id, "sendNow", queued, uuid.NewString()), false)
	changed := inspect()
	if changed.Status != "changed" || changed.SHA256 == legacy.SHA256 {
		t.Fatal(changed)
	}
	if err := os.Remove(filepath.Join(dir, "2-a.png")); err != nil {
		t.Fatal(err)
	}
	call(queueInput(id, "sendNow", queued, uuid.NewString()), false)
	add(false, false)
	if err := os.Symlink(filepath.Join(dir, "1-a.png"), filepath.Join(dir, "2-a.png")); err == nil {
		add(false, false)
	}
	entries, err := os.ReadDir(filepath.Dir(dir))
	if err != nil || len(entries) != 1 || entries[0].Name() != "attachment-source" {
		t.Fatalf("unexpected copies: %v %v", entries, err)
	}
}
