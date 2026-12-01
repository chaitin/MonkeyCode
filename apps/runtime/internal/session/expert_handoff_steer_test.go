package session

import (
	"encoding/json"
	"slices"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func TestPendingExpertHandoffFollowsConsumedCorrection(t *testing.T) {
	for _, tc := range []struct {
		name    string
		correct bool
		nodes   []store.CanvasNodeRef
		want    []string
	}{
		{"only-queued", false, nil, []string{"cat"}},
		{"changed-target", true, []store.CanvasNodeRef{{ID: "dog", Title: "狗", NodeType: "image"}}, []string{"dog"}},
		{"cleared-target", true, nil, []string{}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			disk, err := store.NewStore(t.TempDir(), nil)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(disk.FlushAll)
			info, err := disk.Create(&store.SessionInfo{ID: "s", Cwd: t.TempDir(), Status: "running", Mode: "auto"})
			if err != nil {
				t.Fatal(err)
			}
			s := newLiveSession(info, PhaseRunning)
			s.turn = newTurn()
			m := &Manager{deps: Deps{Store: disk, Clients: NewRegistry(nil)}, sessions: map[string]*LiveSession{"s": s}}
			first := attachmentMessage("放大这张图", nil, []store.CanvasNodeRef{{ID: "cat", Title: "猫", NodeType: "image"}})
			start, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "session/sendMessage", "params": map[string]string{"session_id": "s", "message": first}})
			if _, err := disk.Record("s", store.EventInput{Direction: "out", Message: start, QueueMessageID: "original"}); err != nil {
				t.Fatal(err)
			}
			input, err := disk.ActiveHandoffInput("s")
			if err != nil || input == nil || input.QueueMessageID != "original" {
				t.Fatalf("原输入：%+v %v", input, err)
			}
			h := &expertHandoff{resume: true, eventID: "handoff", input: input, continuation: newTurn(), started: make(chan struct{})}
			s.turn.handoff = h
			send := func(direction, method string, params any) {
				t.Helper()
				raw, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "method": method, "params": params})
				if err != nil {
					t.Fatal(err)
				}
				m.onEngineMessage(engine.Exchange{SessionID: "s", Direction: direction, Message: raw})
			}
			correction := attachmentMessage("改一下目标", nil, tc.nodes)
			send("out", "session/steer", map[string]string{"session_id": "s", "message": correction})
			m.onEngineMessage(engine.Exchange{SessionID: "s", Direction: "in", RequestMethod: "session/steer", Message: json.RawMessage(`{"jsonrpc":"2.0","id":2,"result":{"status":"queued"}}`)})
			if tc.correct {
				send("in", "event/stream", map[string]any{"session_id": "s", "type": "user_message", "data": map[string]string{"source": "steer", "message": correction}})
			}
			send("in", "turn/stopped", map[string]string{"session_id": "s", "stop_reason": "complete"})
			s.turn = nil
			s.handoff = h
			send("in", "turn/started", map[string]string{"session_id": "s", "source": engine.ExpertHandoffSource, "event_id": h.eventID})
			got, err := disk.ActiveHandoffInput("s")
			if err != nil || got == nil || got.NodeIDs == nil || !slices.Equal(got.NodeIDs, tc.want) || got.QueueMessageID != "original" {
				t.Fatalf("专家接到的输入 %+v，期望选区 %v 和原窗口：%v", got, tc.want, err)
			}
		})
	}
}
