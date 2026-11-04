// [INPUT]: 依赖真实事件日志、目标来源字段、检查点与历史重建。
// [OUTPUT]: 验证目标输入先于思考、续跑指令不冒充用户、普通输入与 steer 保留，以及恢复重放不重复。
// [POS]: Goal 对话展示的持久投影回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"encoding/json"
	"reflect"
	"testing"
)

func goalProjectionChange(f *historyFixture, id, origin string, generation, continuation int) {
	f.t.Helper()
	f.record("in", "goal/updated", map[string]any{
		"mutation_origin": origin,
		"goal": map[string]any{
			"goal_id": id, "objective": "检查项目并修复失败测试", "objective_revision": 1,
			"generation": generation, "continuation_index": continuation,
			"status": "active", "is_current": true,
		},
	})
}

func goalProjectionEvent(f *historyFixture, kind, source string, data map[string]any) {
	f.t.Helper()
	f.record("in", "event/stream", map[string]any{"type": kind, "source": source, "data": data})
}

func goalProjectionUsers(messages []*Message) []*Message {
	var users []*Message
	for _, message := range messages {
		if message.Role == "user" {
			users = append(users, message)
		}
	}
	return users
}

func TestGoalProjectionKeepsObjectiveBeforeThoughtAndHidesInternalPrompts(t *testing.T) {
	for _, recovery := range []string{"live", "checkpoint", "old-schema"} {
		t.Run(recovery, func(t *testing.T) {
			f := newHistoryFixture(t)
			goalProjectionChange(f, "goal-1", "user", 1, 0)
			goalProjectionChange(f, "goal-1", "runtime", 1, 1)
			f.record("in", "turn/started", map[string]any{"source": "goal"})
			goalProjectionEvent(f, "user_message", "goal", map[string]any{"message": "内部启动提示，文案可以任意变化"})
			goalProjectionEvent(f, "thinking_delta", "goal", map[string]any{"text": "先检查测试"})
			goalProjectionEvent(f, "model_delta", "goal", map[string]any{"text": "已完成第一步"})
			f.finish()
			goalProjectionChange(f, "goal-1", "runtime", 1, 2)
			f.record("in", "turn/started", map[string]any{"source": "goal"})
			goalProjectionEvent(f, "user_message", "goal", map[string]any{"message": "Another internal continuation prompt."})
			goalProjectionEvent(f, "model_delta", "goal", map[string]any{"text": "全部修复"})
			f.finish()
			events := f.read("events.jsonl")
			if recovery != "live" {
				f.store.Release("session")
				if recovery == "old-schema" {
					var meta map[string]any
					if err := json.Unmarshal(f.read("meta.json"), &meta); err != nil {
						t.Fatal(err)
					}
					meta["schema_version"] = SchemaVersion - 1
					raw, _ := json.Marshal(meta)
					f.write("meta.json", raw)
					f.write("replay.jsonl", []byte("{旧的目标提示投影}"))
				}
				f.store = f.open()
			}
			messages := f.page(f.store, PageOptions{}).Messages
			if len(messages) != 3 || messages[0].Role != "user" || messages[1].Role != "assistant" || messages[2].Role != "assistant" {
				t.Fatalf("wrong goal conversation order: %#v", messages)
			}
			if messages[0].ID != "u-goal-goal-1" || *messages[0].Parts[0].Text != "检查项目并修复失败测试" || messages[1].Parts[0].Type != "thought" {
				t.Fatalf("goal input or thought changed: %#v", messages)
			}
			if !reflect.DeepEqual(events, f.read("events.jsonl")) {
				t.Fatal("history rebuild changed original engine events")
			}
		})
	}
}

func TestGoalProjectionRetainsRealUserInputsEvenWithGoalSource(t *testing.T) {
	f := newHistoryFixture(t)
	const literal = "Continue the current goal."
	f.start(literal)
	goalProjectionChange(f, "goal-1", "user", 1, 0)
	f.event("thinking_delta", map[string]any{"text": "正在处理"})
	goalProjectionEvent(f, "user_message", "goal", map[string]any{"source": "steer", "message": "先补一个边界测试"})
	f.finish()
	users := goalProjectionUsers(f.page(f.store, PageOptions{}).Messages)
	if len(users) != 2 || *users[0].Parts[0].Text != literal || *users[1].Parts[0].Text != "先补一个边界测试" {
		t.Fatalf("real user input was hidden or duplicated: %#v", users)
	}
}

func TestGoalProjectionDoesNotTreatRestoreEditOrResumeAsNewInput(t *testing.T) {
	for _, state := range []struct {
		name, origin             string
		generation, continuation int
	}{
		{"restore", "runtime", 1, 0},
		{"resume-before-first-run", "user", 3, 0},
		{"resume", "user", 3, 2},
		{"running-snapshot", "user", 1, 1},
	} {
		t.Run(state.name, func(t *testing.T) {
			f := newHistoryFixture(t)
			goalProjectionChange(f, "goal-1", state.origin, state.generation, state.continuation)
			if got := goalProjectionUsers(f.page(f.store, PageOptions{}).Messages); len(got) != 0 {
				t.Fatalf("control or restore became user input: %#v", got)
			}
		})
	}
}

func TestGoalProjectionCheckpointDoesNotDuplicateCreation(t *testing.T) {
	for _, pending := range []bool{false, true} {
		t.Run(map[bool]string{false: "completed", true: "pending"}[pending], func(t *testing.T) {
			f := newHistoryFixture(t)
			goalProjectionChange(f, "goal-1", "user", 1, 0)
			if !pending {
				f.event("model_delta", map[string]any{"text": "已处理"})
				f.finish()
			}
			f.store.Release("session")
			f.store = f.open()
			goalProjectionChange(f, "goal-1", "user", 1, 0)
			f.finish()
			users := goalProjectionUsers(f.page(f.store, PageOptions{}).Messages)
			if len(users) != 1 {
				t.Fatalf("goal creation was duplicated across checkpoint: %#v", users)
			}
		})
	}
}
