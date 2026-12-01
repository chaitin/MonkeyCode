// [INPUT]: 依赖真实会话目录、事件投影与历史读取接口。
// [OUTPUT]: 验证持久历史、恢复重放、列表和工具输出读取。
// [POS]: store 的会话读写回归；通过磁盘文件与公开读取结果核对数据。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

// These regressions come from the former TS store/sessions.test.ts. Exercise the
// durable files and public read API, so checkpoint/replay implementation changes
// cannot silently discard history or duplicate a recovered turn.
type historyFixture struct {
	t     *testing.T
	root  string
	store *Store
}

func newHistoryFixture(t *testing.T) *historyFixture {
	t.Helper()
	f := &historyFixture{t: t, root: t.TempDir()}
	f.store = f.open()
	f.create("session")
	return f
}

func (f *historyFixture) open() *Store {
	f.t.Helper()
	s, err := NewStore(f.root, func(id string, err error) { f.t.Errorf("persist %s: %v", id, err) })
	if err != nil {
		f.t.Fatal(err)
	}
	f.t.Cleanup(s.FlushAll)
	return s
}

func (f *historyFixture) create(id string) {
	f.t.Helper()
	_, err := f.store.Create(&SessionInfo{ID: id, Cwd: f.root, Mode: "auto", Status: "created", CreatedAt: "2026-09-08T00:00:00Z", UpdatedAt: "2026-09-08T00:00:00Z"})
	if err != nil {
		f.t.Fatal(err)
	}
}

func (f *historyFixture) path(name string) string {
	return filepath.Join(f.root, "runtime", "sessions", "session", name)
}
func (f *historyFixture) read(name string) []byte {
	f.t.Helper()
	b, err := os.ReadFile(f.path(name))
	if err != nil {
		f.t.Fatal(err)
	}
	return b
}
func (f *historyFixture) write(name string, b []byte) {
	f.t.Helper()
	if err := os.WriteFile(f.path(name), b, 0o600); err != nil {
		f.t.Fatal(err)
	}
}
func (f *historyFixture) record(direction, method string, params map[string]any) {
	f.t.Helper()
	params["session_id"] = "session"
	b, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
	if err != nil {
		f.t.Fatal(err)
	}
	_, err = f.store.Record("session", EventInput{Direction: direction, Message: b, At: "2026-09-08T00:00:01Z"})
	if err != nil {
		f.t.Fatal(err)
	}
}
func (f *historyFixture) start(text string) {
	f.record("out", "session/sendMessage", map[string]any{"message": text})
}
func (f *historyFixture) event(kind string, data map[string]any) {
	f.record("in", "event/stream", map[string]any{"type": kind, "data": data})
}
func (f *historyFixture) finish() {
	f.record("in", "turn/stopped", map[string]any{"stop_reason": "end_turn"})
}
func (f *historyFixture) turn(text string) {
	f.start(text)
	f.event("model_delta", map[string]any{"text": "reply: " + text})
	f.finish()
}
func (f *historyFixture) page(s *Store, options PageOptions) *HistoryPage {
	f.t.Helper()
	p, err := s.Page("session", options)
	if err != nil {
		f.t.Fatal(err)
	}
	return p
}

func TestHistoryRebuildsMissingTruncatedAndOutdatedReplay(t *testing.T) {
	for _, damage := range []string{"missing", "truncated", "outdated"} {
		t.Run(damage, func(t *testing.T) {
			f := newHistoryFixture(t)
			f.turn("hello 👋 中文")
			want := f.page(f.store, PageOptions{}).Messages
			f.store.Release("session")
			events := f.read("events.jsonl")
			switch damage {
			case "missing":
				if err := os.Remove(f.path("replay.jsonl")); err != nil {
					t.Fatal(err)
				}
			case "truncated":
				f.write("replay.jsonl", []byte("{"))
			case "outdated":
				var meta map[string]any
				if err := json.Unmarshal(f.read("meta.json"), &meta); err != nil {
					t.Fatal(err)
				}
				meta["replay_version"] = ReplayVersion - 1
				b, err := json.Marshal(meta)
				if err != nil {
					t.Fatal(err)
				}
				f.write("meta.json", b)
			}
			reopened := f.open()
			if got := f.page(reopened, PageOptions{}).Messages; !reflect.DeepEqual(got, want) {
				t.Fatalf("rebuilt messages: %#v, want %#v", got, want)
			}
			if !bytes.Equal(events, f.read("events.jsonl")) {
				t.Fatal("rebuilding changed the authoritative event log")
			}
			if n := bytes.Count(f.read("replay.jsonl"), []byte("\n")); n != 2 {
				t.Fatalf("replayed %d records, want 2", n)
			}
		})
	}
}

func TestHistoryRecoveryPreservesPartialTurnAndDiscardsOnlyUncommittedTails(t *testing.T) {
	f := newHistoryFixture(t)
	f.turn("completed")
	f.start("pending")
	f.event("model_delta", map[string]any{"text": "durable delta"})
	f.event("tool_call", map[string]any{"id": "unfinished", "name": "Read"})
	f.store.Release("session")
	events := f.read("events.jsonl")
	f.write("events.jsonl", append(append([]byte{}, events...), []byte(`{"partial":`)...))
	f.write("replay.jsonl", append(f.read("replay.jsonl"), []byte("uncommitted garbage")...))
	recovered := f.open()
	page := f.page(recovered, PageOptions{})
	if page.Session.Status != "interrupted" || len(page.Messages) != 4 {
		t.Fatalf("recovery: %+v", page)
	}
	if got := page.Messages[3].Parts[0]; got.Text == nil || *got.Text != "durable delta" {
		t.Fatalf("lost streamed content: %+v", got)
	}
	tool := page.ToolCalls["unfinished"]
	if tool == nil || tool.Status != "failed" || tool.EndedAt == nil {
		t.Fatalf("unfinished tool was not finalized: %+v", tool)
	}
	if !bytes.Equal(events, f.read("events.jsonl")) {
		t.Fatal("recovery must only truncate the incomplete tail")
	}
	recovered.Release("session")
	again := f.page(f.open(), PageOptions{})
	if !reflect.DeepEqual(again.Messages, page.Messages) || !reflect.DeepEqual(again.ToolCalls, page.ToolCalls) {
		t.Fatal("a second recovery duplicated or changed history")
	}
}

func TestHistoryRecoveryReplaysBeyondStaleCheckpointExactlyOnce(t *testing.T) {
	f := newHistoryFixture(t)
	checkpoint := f.read("meta.json")
	f.turn("completed")
	want := f.page(f.store, PageOptions{}).Messages
	f.store.Release("session")
	events := f.read("events.jsonl")
	f.write("meta.json", checkpoint)
	recovered := f.open()
	if !reflect.DeepEqual(f.page(recovered, PageOptions{}).Messages, want) {
		t.Fatal("stale checkpoint lost a completed turn")
	}
	recovered.Release("session")
	if !reflect.DeepEqual(f.page(f.open(), PageOptions{}).Messages, want) || bytes.Count(f.read("replay.jsonl"), []byte("\n")) != 2 {
		t.Fatal("recovery duplicated replay records")
	}
	if !bytes.Equal(events, f.read("events.jsonl")) {
		t.Fatal("recovery fabricated engine messages")
	}
}

func TestHistoryRejectsCompleteCorruptionWithoutRewritingEvidence(t *testing.T) {
	for _, bad := range []string{"not-json", "", string([]byte{0xff}), `{"version":1,"seq":999,"at":"now","message":{"jsonrpc":"2.0"}}`} {
		t.Run(fmt.Sprintf("%q", bad), func(t *testing.T) {
			f := newHistoryFixture(t)
			f.turn("saved")
			f.store.Release("session")
			lines := bytes.Split(f.read("events.jsonl"), []byte("\n"))
			lines[1] = []byte(bad)
			damaged := bytes.Join(lines, []byte("\n"))
			f.write("events.jsonl", damaged)
			if err := os.Remove(f.path("replay.jsonl")); err != nil {
				t.Fatal(err)
			}
			if _, err := f.open().Get("session"); err == nil {
				t.Fatal("complete corrupt record was silently ignored")
			}
			if !bytes.Equal(damaged, f.read("events.jsonl")) {
				t.Fatal("corrupt event log was rewritten")
			}
		})
	}
}

func TestHistoryInvalidMetadataDoesNotReplaceHistoryOrHideHealthySessions(t *testing.T) {
	f := newHistoryFixture(t)
	f.create("healthy")
	f.turn("saved")
	f.store.Release("session")
	events, replay := f.read("events.jsonl"), f.read("replay.jsonl")
	f.write("meta.json", []byte("{invalid"))
	var reported []string
	s, err := NewStore(f.root, func(id string, _ error) { reported = append(reported, id) })
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.FlushAll)
	if _, err := s.Get("session"); err == nil {
		t.Fatal("invalid metadata accepted")
	}
	list := s.List()
	if len(list) != 1 || list[0].ID != "healthy" || !reflect.DeepEqual(reported, []string{"session"}) {
		t.Fatalf("list=%+v, errors=%v", list, reported)
	}
	if !bytes.Equal(events, f.read("events.jsonl")) || !bytes.Equal(replay, f.read("replay.jsonl")) {
		t.Fatal("failed metadata read changed history")
	}
}

func TestHistoryPaginationAndOutlineRemainStableDuringAppend(t *testing.T) {
	f := newHistoryFixture(t)
	for i := 0; i < 5; i++ {
		f.turn(fmt.Sprintf("turn %d 👋", i))
	}
	want := f.page(f.store, PageOptions{}).Messages
	limit := float64(2)
	page := f.page(f.store, PageOptions{Limit: &limit})
	got := page.Messages
	f.turn("appended after the first page")
	for page.OlderCursor != nil {
		page = f.page(f.store, PageOptions{Limit: &limit, Cursor: *page.OlderCursor})
		got = append(page.Messages, got...)
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatal("backward pages duplicated, skipped, or mixed in appended messages")
	}
	outline, err := f.store.Outline("session")
	if err != nil {
		t.Fatal(err)
	}
	if len(outline.Entries) != 6 {
		t.Fatalf("outline has %d entries", len(outline.Entries))
	}
	for _, entry := range outline.Entries {
		if entry.Cursor == nil {
			t.Fatal("completed turn has no cursor")
		}
		p := f.page(f.store, PageOptions{Limit: &limit, Cursor: *entry.Cursor, Direction: "newer"})
		if len(p.Messages) != 2 || p.Messages[0].ID != entry.ID || p.Messages[1].Role != "assistant" {
			t.Fatalf("outline cursor does not load its turn: %+v", p)
		}
	}
}

func TestHistoryRejectsForeignExpiredAndMidRecordCursors(t *testing.T) {
	f := newHistoryFixture(t)
	f.turn("one")
	f.turn("two")
	limit := float64(2)
	first := f.page(f.store, PageOptions{Limit: &limit})
	if first.OlderCursor == nil {
		t.Fatal("missing cursor")
	}
	f.create("other")
	if _, err := f.store.Page("other", PageOptions{Cursor: *first.OlderCursor}); err == nil {
		t.Fatal("foreign session cursor accepted")
	}
	for _, cursor := range []string{"not-base64", *encodeCursor("session", f.store.cache["session"].checkpoint.ReplayGeneration, 1)} {
		for _, direction := range []string{"older", "newer"} {
			if _, err := f.store.Page("session", PageOptions{Cursor: cursor, Direction: direction}); err == nil {
				t.Fatalf("invalid %s cursor accepted: %s", direction, cursor)
			}
		}
	}
	f.store.Release("session")
	if err := os.Remove(f.path("replay.jsonl")); err != nil {
		t.Fatal(err)
	}
	if _, err := f.open().Page("session", PageOptions{Cursor: *first.OlderCursor}); err == nil {
		t.Fatal("cursor from a discarded replay generation accepted")
	}
}

func TestHealthyHistoryReadsDoNotRewriteFiles(t *testing.T) {
	f := newHistoryFixture(t)
	f.turn("saved")
	f.store.Release("session")
	stamp := time.Unix(1_000_000, 0)
	want := map[string][]byte{}
	for _, name := range []string{"meta.json", "events.jsonl", "replay.jsonl"} {
		want[name] = f.read(name)
		if err := os.Chtimes(f.path(name), stamp, stamp); err != nil {
			t.Fatal(err)
		}
	}
	s := f.open()
	f.page(s, PageOptions{})
	if _, err := s.Outline("session"); err != nil {
		t.Fatal(err)
	}
	s.List()
	s.Release("session")
	for name, before := range want {
		info, err := os.Stat(f.path(name))
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(before, f.read(name)) || !info.ModTime().Equal(stamp) {
			t.Fatalf("reading rewrote %s", name)
		}
	}
}

func TestHistoryRejectsNonConversationMessagesAndUnsafeIDs(t *testing.T) {
	f := newHistoryFixture(t)
	for _, method := range []string{"initialize", "_monkeyai/auth/credentials", "session/update", "session/prompt", "session/resources/update"} {
		b, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": method, "params": map[string]any{"token": "never-store-this"}})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := f.store.Record("session", EventInput{Direction: "out", Message: b}); err == nil {
			t.Fatalf("recorded %s", method)
		}
	}
	if len(f.read("events.jsonl")) != 0 {
		t.Fatal("rejected requests reached the event log")
	}
	for _, id := range []string{"../outside", "a/b", `a\b`, "", strings.Repeat("a", 129)} {
		if _, err := f.store.Get(id); err == nil {
			t.Fatalf("unsafe ID accepted: %q", id)
		}
		if err := f.store.Delete(id); err == nil {
			t.Fatalf("unsafe delete accepted: %q", id)
		}
	}
}

func (f *historyFixture) recordAt(direction, method string, params map[string]any, at string) *RecordedEvent {
	f.t.Helper()
	params["session_id"] = "session"
	b, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
	if err != nil {
		f.t.Fatal(err)
	}
	recorded, err := f.store.Record("session", EventInput{Direction: direction, Message: b, At: at})
	if err != nil {
		f.t.Fatal(err)
	}
	return recorded
}

// 助手消息带起止时间：起点是建立它的事件，终点是 turn/stopped 或被 steer 接管的那一刻；收尾的记录把用时报给客户端。
func TestAssistantMessagesCarryTurnTimings(t *testing.T) {
	f := newHistoryFixture(t)
	at := func(second int) string { return fmt.Sprintf("2026-09-08T00:00:%02dZ", second) }
	ms := func(second int) int64 { return parseMillis(at(second)) }
	f.recordAt("out", "session/sendMessage", map[string]any{"message": "hello"}, at(1))
	f.recordAt("in", "event/stream", map[string]any{"type": "model_delta", "data": map[string]any{"text": "first"}}, at(3))
	if recorded := f.recordAt("in", "event/stream", map[string]any{"type": "user_message", "data": map[string]any{"source": "steer", "message": "also"}}, at(5)); len(recorded.MessageTimings) != 0 {
		t.Fatalf("steer must not report timings before the turn ends: %+v", recorded.MessageTimings)
	}
	f.recordAt("in", "event/stream", map[string]any{"type": "model_delta", "data": map[string]any{"text": "second"}}, at(6))
	recorded := f.recordAt("in", "turn/stopped", map[string]any{"stop_reason": "end_turn"}, at(9))

	want := []MessageTiming{{ID: "a-turn-1", StartedAt: ms(1), EndedAt: ms(5)}, {ID: "a-steer-3", StartedAt: ms(5), EndedAt: ms(9)}}
	if !reflect.DeepEqual(recorded.MessageTimings, want) {
		t.Fatalf("timings = %+v, want %+v", recorded.MessageTimings, want)
	}
	timings := map[string]MessageTiming{}
	for _, m := range f.page(f.store, PageOptions{}).Messages {
		if m.Role == "user" {
			if m.StartedAt != 0 || m.EndedAt != nil {
				t.Fatalf("user message %s must not carry timings: %+v", m.ID, m)
			}
			continue
		}
		if m.EndedAt == nil {
			t.Fatalf("assistant message %s has no end: %+v", m.ID, m)
		}
		timings[m.ID] = MessageTiming{ID: m.ID, StartedAt: m.StartedAt, EndedAt: *m.EndedAt}
	}
	for _, w := range want {
		if !reflect.DeepEqual(timings[w.ID], w) {
			t.Fatalf("history %s = %+v, want %+v", w.ID, timings[w.ID], w)
		}
	}
	// 新输入打断进行中的轮次：原回复在上一条事件处收尾，用时不会倒退成负数
	f.recordAt("out", "session/sendMessage", map[string]any{"message": "again"}, at(12))
	f.recordAt("in", "event/stream", map[string]any{"type": "model_delta", "data": map[string]any{"text": "third"}}, at(14))
	interrupted := f.recordAt("out", "session/sendMessage", map[string]any{"message": "newer"}, at(10))
	if got := interrupted.MessageTimings; len(got) != 1 || got[0].ID != "a-turn-6" || got[0].StartedAt != ms(12) || got[0].EndedAt != ms(14) {
		t.Fatalf("interrupted timings = %+v", got)
	}
	f.recordAt("in", "turn/stopped", map[string]any{"stop_reason": "end_turn"}, at(11))
	last := f.page(f.store, PageOptions{}).Messages
	if m := last[len(last)-1]; m.Role != "assistant" || m.StartedAt != ms(10) || m.EndedAt == nil || *m.EndedAt != ms(11) {
		t.Fatalf("latest assistant message = %+v", m)
	}
}

func TestListCardPreviewUsesFirstUserMessage(t *testing.T) {
	f := newHistoryFixture(t)
	f.turn("先做标题和正文\n\n本次设计偏好：不要进卡片")
	f.record("out", "session/sendMessage", map[string]any{"message": "第二条不进卡片\n[文件] .monkeyai/uploads/attachment-1/notes.txt\t\"notes.txt\""})
	f.store.Release("session")
	listed := f.store.List()
	if len(listed) != 1 || listed[0].Card == nil || listed[0].Card.Text != "先做标题和正文" || len(listed[0].Card.Attachments) != 0 {
		t.Fatalf("card = %#v", listed[0].Card)
	}
}

func TestListCardPreviewKeepsAttachmentName(t *testing.T) {
	f := newHistoryFixture(t)
	f.start("整理反馈\n[图片] .monkeyai/uploads/attachment-1/shot.png\t\"shot.png\"")
	f.finish()
	f.store.Release("session")
	card := f.store.List()[0].Card
	if card == nil || card.Text != "整理反馈" || len(card.Attachments) != 1 || card.Attachments[0] != "shot.png" {
		t.Fatalf("card = %#v", card)
	}
}
