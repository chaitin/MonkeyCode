package store

import (
	"encoding/json"
	"slices"
	"testing"
)

func TestHandoffInputExpiresWithTurnAndRespectsSteer(t *testing.T) {
	f := newHistoryFixture(t)
	start, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "method": "turn/started", "params": map[string]string{"session_id": "session", "source": "expert_handoff"}})
	if _, err := f.store.Record("session", EventInput{Direction: "in", Message: start, HandoffInput: &HandoffInput{NodeIDs: []string{"title", "image"}, QueueMessageID: "original"}}); err != nil {
		t.Fatal(err)
	}
	check := func(want []string, original string) {
		t.Helper()
		input, err := f.store.ActiveHandoffInput("session")
		if err != nil || input == nil || input.NodeIDs == nil || !slices.Equal(input.NodeIDs, want) || input.QueueMessageID != original {
			t.Fatalf("续办输入错误：%+v，%v", input, err)
		}
	}
	check([]string{"title", "image"}, "original")
	f.event("user_message", map[string]any{"source": "steer", "message": "不引用任何节点"})
	check([]string{}, "original")
	f.finish()
	if ids, err := f.store.InputSelection("session"); err != nil || ids != nil {
		t.Fatalf("轮次已结束仍保留选区：%v，%v", ids, err)
	}
	f.record("in", "turn/started", map[string]any{"source": "notification"})
	check([]string{}, "")
}
