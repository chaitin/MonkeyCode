package session

import (
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
)

func TestCompactionNotificationsPreserveDisplayStatus(t *testing.T) {
	for _, state := range []struct{ raw, expected string }{{"starting", "in_progress"}, {"", "completed"}, {"failed", "failed"}, {"interrupted", "cancelled"}} {
		t.Run(state.expected, func(t *testing.T) {
			result := translateEngineEvent(&engine.Event{Type: "compaction", Data: map[string]any{"kind": "auto", "status": state.raw}}, &eventSession{}, nil)
			if len(result.Updates) != 1 || result.Updates[0]["status"] != state.expected {
				t.Fatalf("wrong status: %#v", result.Updates)
			}
		})
	}
	for _, kind := range []string{"micro", "tool_result_summary"} {
		result := translateEngineEvent(&engine.Event{Type: "compaction", Data: map[string]any{"kind": kind, "status": "starting"}}, &eventSession{}, nil)
		if len(result.Updates) != 0 {
			t.Fatalf("微压缩不应产生提示: %#v", result.Updates)
		}
	}
}
