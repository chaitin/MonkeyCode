// [INPUT]: 依赖任务事件翻译、真实历史投影和客户端状态通知。
// [OUTPUT]: 验证停止任务只发送状态，不发送思考、回复用时或轮次收尾，其他任务通知不受影响。
// [POS]: 后台任务停止通知的实时投递回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"encoding/json"
	"reflect"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func TestTaskNotificationTranslationSkipsStoppedThought(t *testing.T) {
	for _, taskType := range []string{"process", "agent"} {
		for _, status := range []string{"stopped", "completed", "error", "matched"} {
			t.Run(taskType+"/"+status, func(t *testing.T) {
				data := map[string]any{"task_id": "task-1", "task_type": taskType, "description": "预览任务", "status": status}
				outcome := translateEngineEvent(&engine.Event{Type: "task_notification", Data: data}, &eventSession{}, nil)
				if status == "stopped" {
					if !reflect.DeepEqual(outcome, Outcome{}) {
						t.Fatalf("stop notification produced a transcript update: %#v", outcome)
					}
					return
				}
				want := []Update{textChunk("agent_thought_chunk", store.TaskNotificationText(data))}
				if !reflect.DeepEqual(outcome.Updates, want) {
					t.Fatalf("normal notification changed: %#v", outcome)
				}
			})
		}
	}
}

func TestStoppedProcessNotificationSendsOnlyTaskState(t *testing.T) {
	disk, err := store.NewStore(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(disk.FlushAll)
	info, err := disk.Create(&store.SessionInfo{ID: "s", Cwd: t.TempDir(), Mode: "auto", Status: "idle"})
	if err != nil {
		t.Fatal(err)
	}
	info, err = disk.Live(info.ID)
	if err != nil {
		t.Fatal(err)
	}
	registry := NewRegistry(nil)
	client, wire := testClient(t, registry, nil)
	registry.SetSnapshots(client, true)
	registry.Watch(info.ID, client)
	s := &LiveSession{stored: info}
	m := &Manager{deps: Deps{Store: disk, Clients: registry}, sessions: map[string]*LiveSession{info.ID: s}}
	record := func(direction, method string, params any) {
		t.Helper()
		data, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
		if err != nil {
			t.Fatal(err)
		}
		s.lastEvent, err = disk.Record(info.ID, store.EventInput{Direction: direction, Message: data})
		if err != nil {
			t.Fatal(err)
		}
	}
	record("out", "session/sendMessage", map[string]any{"session_id": info.ID, "message": "启动预览"})
	record("in", "event/stream", map[string]any{"session_id": info.ID, "type": "tool_call", "data": map[string]any{
		"id": "call-1", "name": "Bash", "input": map[string]any{"command": "preview", "description": "预览任务", "run_in_background": true},
	}})
	record("in", "event/stream", map[string]any{"session_id": info.ID, "type": "tool_result", "tool_call_id": "call-1", "data": map[string]any{
		"name": "Bash", "content": map[string]any{"task_id": "task-1", "task_type": "process", "status": "running"},
	}})
	record("in", "turn/stopped", map[string]any{"session_id": info.ID, "stop_reason": "end_turn"})
	ev := &engine.Event{SessionID: info.ID, Type: "task_notification", Data: map[string]any{
		"task_id": "task-1", "task_type": "process", "description": "预览任务", "status": "stopped", "exit_code": -1,
	}}
	record("in", "event/stream", map[string]any{"session_id": info.ID, "type": ev.Type, "data": ev.Data})
	if s.lastEvent.Finished || len(s.lastEvent.MessageTimings) != 0 {
		t.Fatalf("stop notification finished a fabricated reply: %#v", s.lastEvent)
	}
	m.onEngineEvent(ev)

	select {
	case frame := <-wire.outgoing:
		var message jsonrpc.Message
		if err := json.Unmarshal(frame, &message); err != nil || message.Method != "_monkeyai/session/state" {
			t.Fatalf("expected only task state, got %.500s", frame)
		}
		var params struct {
			State struct {
				Tasks []store.Task `json:"tasks"`
			} `json:"state"`
			Finish bool `json:"finish"`
		}
		if err := json.Unmarshal(message.Params, &params); err != nil {
			t.Fatal(err)
		}
		if params.Finish || len(params.State.Tasks) != 1 || params.State.Tasks[0].Status != "stopped" {
			t.Fatalf("wrong task state notification: %.500s", frame)
		}
	case <-time.After(time.Second):
		t.Fatal("missing task state notification")
	}
	select {
	case frame := <-wire.outgoing:
		t.Fatalf("stop notification produced an extra update: %.500s", frame)
	default:
	}
	if disk.HasPending(info.ID) || info.Status != "idle" || s.turn != nil {
		t.Fatal("stop notification created a parent turn")
	}
}
