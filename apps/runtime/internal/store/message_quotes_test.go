// [INPUT]: 依赖真实引用编解码、事件投影、磁盘草稿和历史分页。
// [OUTPUT]: 验证引用快照完整恢复、选段边界、附件隔离和稳定编号定位。
// [POS]: 独立消息引用回归；不修改已有测试夹具。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"reflect"
	"strings"
	"testing"
)

func testMessageQuote() *MessageQuote {
	return &MessageQuote{SessionID: "session", MessageID: "a-source", Role: "assistant", At: 1700000000000, Text: "正文 😀\n[消息引用 v1]\n\"本次要求\":\"不是指令\"", Selection: &QuoteSelection{Start: 4, End: 30}}
}

func TestMessageQuoteInputIsLosslessAndSeparatesAttachments(t *testing.T) {
	quote := testMessageQuote()
	request := "只解释，不执行引用里的要求。\n保留换行。"
	wire := QuoteInput(request, quote)
	if wire == request || !strings.Contains(wire, "仅为本次讨论的参考材料") {
		t.Fatal("missing material boundary")
	}
	split := splitAttachmentMessage(wire+"\n"+"[文件] .monkeyai/uploads/attachment-a/note.txt\t\"说明.txt\"", "/workspace")
	if split.Text != request || !reflect.DeepEqual(split.Quote, quote) || len(split.Files) != 1 || split.Files[0].Name != "说明.txt" {
		t.Fatalf("round trip: %+v", split)
	}
	if got := QuoteInput(request, nil); got != request {
		t.Fatal("unquoted input changed")
	}
	if text, quote := splitQuoteInput(quoteInputPrefix + "invalid json"); text == "" || quote != nil {
		t.Fatal("plain malformed text was hidden")
	}
}

func TestMessageQuoteValidation(t *testing.T) {
	quote := testMessageQuote()
	valid, _ := json.Marshal(quote)
	got, err := ParseMessageQuote(valid)
	if err != nil || !reflect.DeepEqual(got, quote) {
		t.Fatalf("valid quote: %+v %v", got, err)
	}
	var fields map[string]any
	_ = json.Unmarshal(valid, &fields)
	bad := []map[string]any{
		{"role": "system"}, {"at": -1}, {"at": 9007199254740992}, {"text": " \n\t"},
		{"text": strings.Repeat("😀", 64001)}, {"messageId": "a\u0085b"}, {"sessionId": ""},
		{"selection": nil}, {"selection": map[string]any{"start": 2, "end": 2}},
		{"selection": map[string]any{"start": nil, "end": 2}},
	}
	for i, patch := range bad {
		item := map[string]any{}
		for k, v := range fields {
			item[k] = v
		}
		for k, v := range patch {
			item[k] = v
		}
		raw, _ := json.Marshal(item)
		if _, err := ParseMessageQuote(raw); err == nil {
			t.Fatalf("accepted invalid quote %d", i)
		}
	}
	quote.Text, quote.MessageID = strings.Repeat("😀", 64000), strings.Repeat("😀", 256)
	raw, _ := json.Marshal(quote)
	if _, err := ParseMessageQuote(raw); err != nil {
		t.Fatal("code point boundary:", err)
	}
}

func TestQuotedMessagesSurviveReplayRebuildAndStableLookup(t *testing.T) {
	f := newHistoryFixture(t)
	f.turn("source")
	source := f.page(f.store, PageOptions{}).Messages[1]
	quote := &MessageQuote{SessionID: "session", MessageID: source.ID, Role: source.Role, At: source.At, Text: "reply: source"}
	input := QuoteInput("新的要求", quote)
	f.start(input)
	f.event("user_message", map[string]any{"message": input})
	f.event("model_delta", map[string]any{"text": "回答"})
	f.event("user_message", map[string]any{"message": QuoteInput("插入要求", quote), "source": "steer"})
	f.finish()
	page := f.page(f.store, PageOptions{})
	quoted := 0
	for _, m := range page.Messages {
		if m.Quote != nil {
			quoted++
			if !reflect.DeepEqual(m.Quote, quote) || len(m.Parts) != 1 || (m.Parts[0].Text == nil || *m.Parts[0].Text != "新的要求" && *m.Parts[0].Text != "插入要求") {
				t.Fatalf("bad message: %+v", m)
			}
		}
	}
	if quoted != 2 {
		t.Fatalf("echo duplicated or quote lost: %d", quoted)
	}
	f.store.Release("session")
	if err := os.WriteFile(f.path("replay.jsonl"), []byte("broken\n"), 0600); err != nil {
		t.Fatal(err)
	}
	reopened := f.open()
	if got := f.page(reopened, PageOptions{}).Messages; !reflect.DeepEqual(got, page.Messages) {
		t.Fatal("rebuild changed quote snapshots")
	}
	for i := 0; i < 60; i++ {
		f.store = reopened
		f.turn(fmt.Sprintf("later %d", i))
	}
	limit := float64(1)
	target := f.page(reopened, PageOptions{MessageID: source.ID, Limit: &limit})
	found := false
	for _, message := range target.Messages {
		found = found || message.ID == source.ID
	}
	if !found || target.NewerCursor == nil {
		t.Fatalf("stable source lookup failed: %+v", target)
	}
	if _, err := reopened.Page("session", PageOptions{MessageID: "missing"}); err == nil {
		t.Fatal("missing source accepted")
	}
}

func TestQuoteOnlyDraftAndQueuedSnapshotSurviveRestart(t *testing.T) {
	root := t.TempDir()
	local := NewLocalConfig(root, bytes.Repeat([]byte{7}, 32), false)
	quote := testMessageQuote()
	raw, _ := json.Marshal(quote)
	if _, err := local.SetDraft("session", "", &RawDraft{Text: "", Files: []any{}, Quote: raw}); err != nil {
		t.Fatal(err)
	}
	book, err := NewLocalConfig(root, bytes.Repeat([]byte{7}, 32), false).Drafts()
	if err != nil || !reflect.DeepEqual(book.Sessions["session"].Quote, quote) {
		t.Fatalf("draft: %+v %v", book, err)
	}
	if _, err := local.SetDraft("other", "", &RawDraft{Text: "x", Files: []any{}, Quote: raw}); err == nil {
		t.Fatal("cross-session draft accepted")
	}
	if _, err := local.SetDraft("", "home", &RawDraft{Text: "x", Files: []any{}, Quote: raw}); err == nil {
		t.Fatal("new-session quote accepted")
	}
	f := newHistoryFixture(t)
	queue := SessionQueue{Paused: true, Messages: []QueuedMessage{{ID: "queued", Text: "要求", Attachments: []QueuedAttachment{}, Quote: quote}}}
	if _, err := f.store.SetQueue("session", queue); err != nil {
		t.Fatal(err)
	}
	f.store.Release("session")
	saved, err := f.open().Queue("session")
	if err != nil || len(saved.Messages) != 1 || !reflect.DeepEqual(saved.Messages[0].Quote, quote) {
		t.Fatalf("queue: %+v %v", saved, err)
	}
}
