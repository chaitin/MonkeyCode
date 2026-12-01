package store

import (
	"bytes"
	"testing"
)

func TestTurnOutcomeFollowsOnlyItsUserMessage(t *testing.T) {
	f := newHistoryFixture(t)
	check := func(anchor, want string) {
		t.Helper()
		got, err := f.store.TurnOutcome("session", anchor)
		if err != nil || got != want {
			t.Fatalf("%s: %q, %v; want %q", anchor, got, err, want)
		}
	}
	f.start("查行情")
	first := f.store.UserMessage("session").ID
	f.event("model_delta", map[string]any{"text": "正在查询"})
	check(first, "running")
	f.record("in", "turn/stopped", map[string]any{"stop_reason": "interrupted"})
	f.start("后续追问")
	second := f.store.UserMessage("session").ID
	check(first, "interrupted")
	check(second, "running")
	f.event("model_delta", map[string]any{"text": "没查到数据"})
	f.finish()
	check(second, "idle")
	check("u-turn-99999", "")
	// 模拟旧版已经落盘的回放；保持每行大小和检查点边界不变。
	f.write("replay.jsonl", bytes.ReplaceAll(f.read("replay.jsonl"), []byte("turnStatus"), []byte("legacyHint")))
	check(first, "interrupted")
	check(second, "idle")
}

func TestTurnOutcomeAfterRestartWithoutStopEvent(t *testing.T) {
	f := newHistoryFixture(t)
	f.start("重启前的任务")
	anchor := f.store.UserMessage("session").ID
	f.event("model_delta", map[string]any{"text": "执行到一半"})
	f.store.FlushAll()
	f.store = f.open()
	verify := func() {
		t.Helper()
		got, err := f.store.TurnOutcome("session", anchor)
		if err != nil || got != "interrupted" {
			t.Fatalf("%q, %v", got, err)
		}
	}
	verify()
	f.write("replay.jsonl", bytes.ReplaceAll(f.read("replay.jsonl"), []byte("turnStatus"), []byte("legacyHint")))
	verify()
	f.turn("后续正常结束")
	if got, err := f.store.TurnOutcome("session", anchor); err != nil || got != "" {
		t.Fatalf("旧历史缺乏证据时不能借用后续结果: %q, %v", got, err)
	}
}
