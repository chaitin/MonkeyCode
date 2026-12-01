package store

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"testing"
)

func TestChatForkAvailabilityFollowsTerminalResult(t *testing.T) {
	for _, reason := range []string{"error", "interrupted", "output_limit", "complete", "end_turn"} {
		t.Run(reason, func(t *testing.T) {
			f := newHistoryFixture(t)
			f.start("question")
			f.event("model_delta", map[string]any{"text": "reply"})
			receipt := f.recordAt("in", "turn/stopped", map[string]any{"stop_reason": reason}, "2026-12-01T01:02:03Z")
			blocked := reason != "complete" && reason != "end_turn"
			if len(receipt.MessageTimings) != 1 || receipt.MessageTimings[0].ForkBlocked != blocked {
				t.Fatalf("live: %+v", receipt.MessageTimings)
			}
			page := f.page(f.store, PageOptions{})
			if len(page.Messages) != 2 || page.Messages[1].ForkBlocked != blocked {
				t.Fatalf("history: %+v", page.Messages)
			}
		})
	}
}

func TestLegacyChatForkUsesSelectedCompletedAnswer(t *testing.T) {
	f := newHistoryFixture(t)
	for i := 1; i <= 3; i++ {
		f.start(fmt.Sprint(i))
		f.event("model_delta", map[string]any{"text": "iden"})
		f.event("thinking_delta", map[string]any{"text": "not visible"})
		f.event("model_delta", map[string]any{"text": "tical"})
		f.record("in", "turn/stopped", map[string]any{"stop_reason": "complete", "session_id": "session"})
	}
	page := f.page(f.store, PageOptions{})
	var answers []string
	for _, m := range page.Messages {
		if m.Role == "assistant" {
			answers = append(answers, m.ID)
		}
	}
	end, c, a, err := f.store.ResolveChatFork("session", answers[1])
	if err != nil || c != 0 || a.Completed != 2 || a.Digest != fmt.Sprintf("%x", sha256.Sum256([]byte("identical"))) {
		t.Fatalf("legacy: %+v %v", a, err)
	}
	f.create("child")
	if err = f.store.ImportForkHistory("session", "child", end); err != nil {
		t.Fatal(err)
	}
	_, _, a, err = f.store.ResolveChatFork("child", answers[0])
	if err != nil || a.Completed != 1 {
		t.Fatalf("inherited: %+v %v", a, err)
	}
}

func TestLegacyIdleForkUsesActualStopReason(t *testing.T) {
	f := newHistoryFixture(t)
	for _, reason := range []string{"end_turn", "output_limit"} {
		f.start("question")
		f.event("model_delta", map[string]any{"text": "answer"})
		f.record("in", "turn/stopped", map[string]any{"stop_reason": reason})
	}
	f.store.FlushAll()
	// 去掉新版字段但保留每行长度，使旧检查点无需重建即可直接读取。
	replay := f.read("replay.jsonl")
	for _, field := range []string{`"forkStopKnown":true,`, `"forkBlocked":true,`} {
		if !bytes.Contains(replay, []byte(field)) {
			t.Fatalf("missing %s", field)
		}
		replay = bytes.ReplaceAll(replay, []byte(field), bytes.Repeat([]byte(" "), len(field)))
	}
	f.write("replay.jsonl", replay)
	limit := float64(2)
	latest := f.page(f.store, PageOptions{Limit: &limit})
	if len(latest.Messages) != 2 || !latest.Messages[1].ForkBlocked || latest.OlderCursor == nil {
		t.Fatalf("latest: %+v", latest)
	}
	// 把测试日志中已查过的最后一行变为不可解析；重新扫描它就会导致下一页失败。
	log := f.read("events.jsonl")
	start := bytes.LastIndexByte(bytes.TrimSuffix(log, []byte("\n")), '\n') + 1
	log[start] = '!'
	f.write("events.jsonl", log)
	older := f.page(f.store, PageOptions{Cursor: *latest.OlderCursor, Limit: &limit})
	if len(older.Messages) != 2 || older.Messages[1].ForkBlocked {
		t.Fatalf("older: %+v", older)
	}
	if again := f.page(f.store, PageOptions{Limit: &limit}); !again.Messages[1].ForkBlocked {
		t.Fatal("重复访问丢失了原先的结束状态")
	}
}

func TestChatForkIncludesOnlySelectedReply(t *testing.T) {
	f := newHistoryFixture(t)
	f.start("before")
	f.event("model_delta", map[string]any{"text": "first reply"})
	f.record("in", "turn/stopped", map[string]any{"session_id": "session", "stop_reason": "complete", "fork_cursor": 123})
	f.turn("later-secret")
	f.create("child")
	end, cursor, err := f.store.ForkBoundary("session", "a-turn-1")
	if err != nil || cursor != 123 {
		t.Fatalf("boundary: %d %d %v", end, cursor, err)
	}
	if err := f.store.ImportForkHistory("session", "child", end); err != nil {
		t.Fatal(err)
	}
	page, err := f.store.Page("child", PageOptions{})
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(page.Messages)
	if !bytes.Contains(b, []byte("first reply")) || bytes.Contains(b, []byte("later-secret")) {
		t.Fatalf("incorrect child prefix: %s", b)
	}
	if _, _, err := f.store.ForkBoundary("session", "u-turn-1"); err == nil {
		t.Fatal("accepted user message")
	}
}
