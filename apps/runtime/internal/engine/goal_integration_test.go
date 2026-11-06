// [INPUT]: 显式指定的锁定引擎与确定性的本机模型协议替身。
// [OUTPUT]: 验证真实目标循环、幂等暂停、编辑、恢复确认、普通问答隔离、完成与清除；真实事件投影先显示目标，内部续跑不冒充用户且恢复不重复。
// [POS]: 跨进程 Goal 接线验收；替身返回完整用量，不调用外部模型。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package engine_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
)

func TestGoalLifecycleWithRealEngine(t *testing.T) {
	bin := os.Getenv("MONKEYAI_TEST_GOAL_ENGINE")
	if bin == "" {
		t.Skip("set MONKEYAI_TEST_GOAL_ENGINE to the pinned engine binary")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	profile, workspace := t.TempDir(), t.TempDir()
	transcripts, err := store.NewStore(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(transcripts.FlushAll)
	var responseMode, calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Stream bool              `json:"stream"`
			Tools  []json.RawMessage `json:"tools"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		if !body.Stream {
			_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"fixture"}}]}`))
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		delta, reason := map[string]any{"role": "assistant", "content": "Fixture response."}, "stop"
		program := ""
		if len(body.Tools) > 0 && responseMode.Load() == 0 {
			program = `await tools.GoalUpdate({status:"blocked",reason:"Waiting for the fixture decision.",reason_code:"fixture_wait"});`
		}
		if len(body.Tools) > 0 && responseMode.CompareAndSwap(2, 3) {
			program = `await tools.GoalUpdate({status:"complete",requirements_evidence:[{requirement:"Return the fixture result.",result:"satisfied",evidence_refs:["fixture:local-model"]}],final_response:"Goal fixture done."});`
		}
		if program != "" {
			args, _ := json.Marshal(map[string]string{"code": program})
			delta = map[string]any{"role": "assistant", "tool_calls": []any{map[string]any{"index": 0, "id": fmt.Sprintf("goal-%d", calls.Add(1)), "type": "function", "function": map[string]any{"name": "ExecuteCode", "arguments": string(args)}}}}
			reason = "tool_calls"
		}
		for _, choice := range []any{map[string]any{"index": 0, "delta": delta}, map[string]any{"index": 0, "delta": map[string]any{}, "finish_reason": reason}} {
			raw, _ := json.Marshal(map[string]any{"id": "goal-fixture", "object": "chat.completion.chunk", "choices": []any{choice}})
			_, _ = fmt.Fprintf(w, "data: %s\n\n", raw)
		}
		_, _ = w.Write([]byte("data: {\"choices\":[],\"usage\":{\"prompt_tokens\":10,\"completion_tokens\":2,\"total_tokens\":12}}\n\ndata: [DONE]\n\n"))
	}))
	defer upstream.Close()
	type goalState struct {
		ID         string `json:"goal_id"`
		Generation uint64 `json:"generation"`
		Objective  string `json:"objective"`
		Status     string `json:"status"`
		Current    bool   `json:"is_current"`
		Turns      int    `json:"auto_turns"`
	}
	decode := func(raw json.RawMessage) goalState {
		t.Helper()
		var g goalState
		if err := json.Unmarshal(raw, &g); err != nil {
			t.Fatal(err)
		}
		return g
	}
	stopped := make(chan *engine.TurnStopped, 32)
	var eventMu sync.Mutex
	var toolResults []string
	var autonomous atomic.Bool
	start := func(resume string) (*engine.OhMyAgent, *engine.Session) {
		t.Helper()
		e, err := engine.NewOhMyAgent(engine.Options{Bin: bin, ProfileDir: profile})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(e.Stop)
		e.Handlers().Message = append(e.Handlers().Message, func(exchange engine.Exchange) {
			if exchange.SessionID == "" {
				return
			}
			if info, err := transcripts.Live(exchange.SessionID); err != nil || info == nil {
				return
			}
			var message struct {
				Method string `json:"method"`
			}
			_ = json.Unmarshal(exchange.Message, &message)
			method := message.Method
			if method == "" {
				method = exchange.RequestMethod
			}
			switch method {
			case "goal/updated", "goal/cleared", "turn/started", "turn/stopped", "event/stream", "session/sendMessage":
				if _, err := transcripts.Record(exchange.SessionID, store.EventInput{Direction: exchange.Direction, Message: exchange.Message, RequestMethod: exchange.RequestMethod}); err != nil {
					t.Errorf("project real goal event: %v", err)
				}
			}
		})
		e.Handlers().TurnStarted = append(e.Handlers().TurnStarted, func(_ string, source string) {
			if source == "goal" {
				autonomous.Store(true)
			}
		})
		e.Handlers().TurnStopped = append(e.Handlers().TurnStopped, func(v *engine.TurnStopped) {
			select {
			case stopped <- v:
			default:
			}
		})
		e.Handlers().Event = append(e.Handlers().Event, func(event *engine.Event) {
			if event.Type == "tool_result" {
				eventMu.Lock()
				toolResults = append(toolResults, fmt.Sprint(event.Data["content"]))
				if len(toolResults) > 8 {
					toolResults = toolResults[1:]
				}
				eventMu.Unlock()
			}
		})
		if _, err = e.Start(ctx); err != nil {
			t.Fatal(err)
		}
		created, err := e.CreateSession(ctx, engine.CreateSessionParams{GoalMode: true, Cwd: workspace, Resume: resume, PermissionMode: "bypassPermissions", Model: "goal-fixture",
			ModelConfig:    &engine.ModelConfig{Name: "goal-fixture", Type: "openai-chat", Model: "goal-fixture", BaseURL: upstream.URL, APIKey: "fixture", ContextWindow: 128000, MaxOutput: 2000},
			ResourceConfig: &engine.ResourceConfig{Revision: 1, Rules: []engine.ResourceRef{}, Skills: []engine.ResourceRef{}, Experts: []engine.ResourceRef{}, MCPConfig: engine.MCPConfig{Servers: []engine.MCPServer{}}}})
		if err != nil {
			t.Fatal(err)
		}
		if resume == "" {
			if _, err := transcripts.Create(&store.SessionInfo{ID: created.SessionID, Cwd: workspace, Mode: "auto", Status: "idle"}); err != nil {
				t.Fatal(err)
			}
		}
		if !created.GoalModeAvailable {
			t.Fatal("real session did not negotiate Goal")
		}
		return e, created
	}
	awaitStopped := func() {
		t.Helper()
		select {
		case stop := <-stopped:
			if stop.StopReason == "error" {
				t.Fatalf("fixture turn failed: %+v", stop)
			}
		case <-ctx.Done():
			t.Fatal("automatic turn did not stop at the fixture checkpoint")
		}
	}
	e, created := start("")
	run := func(request engine.GoalControl) goalState {
		t.Helper()
		result, err := e.Goal(ctx, request)
		if err != nil {
			t.Fatal(err)
		}
		return decode(result.Goal)
	}
	g := run(engine.GoalControl{SessionID: created.SessionID, Action: "create", RequestID: uuid.NewString(), ExpectedAbsent: true, Objective: "Return the fixture result."})
	awaitStopped()
	page, err := transcripts.Page(created.SessionID, store.PageOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Messages) < 2 || page.Messages[0].Role != "user" || *page.Messages[0].Parts[0].Text != "Return the fixture result." || page.Messages[1].Role != "assistant" {
		t.Fatalf("real goal input did not precede assistant output: %#v", page.Messages)
	}
	g = run(engine.GoalControl{SessionID: created.SessionID, Action: "get"})
	if !autonomous.Load() || g.Status != "blocked" {
		t.Fatalf("autonomous goal did not reach checkpoint: %+v", g)
	}
	pause := engine.GoalControl{SessionID: created.SessionID, Action: "pause", RequestID: uuid.NewString(), ExpectedGoalID: g.ID, ExpectedGeneration: g.Generation}
	g = run(pause)
	if g.Status != "paused" {
		t.Fatal("pause was not persisted")
	}
	again := run(pause)
	if again.Generation != g.Generation {
		t.Fatal("retry executed pause twice")
	}
	g = run(engine.GoalControl{SessionID: created.SessionID, Action: "edit", RequestID: uuid.NewString(), ExpectedGoalID: g.ID, ExpectedGeneration: g.Generation, Objective: "Return the edited fixture result."})
	if g.Objective != "Return the edited fixture result." {
		t.Fatal("edit did not reach engine")
	}
	before := g.Turns
	g = run(engine.GoalControl{SessionID: created.SessionID, Action: "resume", RequestID: uuid.NewString(), ExpectedGoalID: g.ID, ExpectedGeneration: g.Generation})
	awaitStopped()
	g = run(engine.GoalControl{SessionID: created.SessionID, Action: "get"})
	if g.Turns <= before {
		t.Fatal("resume did not execute another automatic turn")
	}
	e.Stop()
	e, created = start(created.SessionID)
	g = decode(created.Goal)
	if g.Status == "active" {
		t.Fatalf("restart silently resumed spending: %+v", g)
	}
	g = run(engine.GoalControl{SessionID: created.SessionID, Action: "pause", RequestID: uuid.NewString(), ExpectedGoalID: g.ID, ExpectedGeneration: g.Generation})
	responseMode.Store(1)
	before = g.Turns
	if err := e.SendMessage(ctx, created.SessionID, "Explain the plan without resuming the goal."); err != nil {
		t.Fatal(err)
	}
	awaitStopped()
	g = run(engine.GoalControl{SessionID: created.SessionID, Action: "get"})
	if g.Status != "paused" || g.Turns != before {
		t.Fatalf("ordinary chat changed goal work: %+v", g)
	}
	responseMode.Store(2)
	g = run(engine.GoalControl{SessionID: created.SessionID, Action: "resume", RequestID: uuid.NewString(), ExpectedGoalID: g.ID, ExpectedGeneration: g.Generation})
	awaitStopped()
	g = run(engine.GoalControl{SessionID: created.SessionID, Action: "get"})
	if g.Status != "complete" {
		eventMu.Lock()
		defer eventMu.Unlock()
		t.Fatalf("goal did not complete: %+v tool results=%v", g, toolResults)
	}
	page, err = transcripts.Page(created.SessionID, store.PageOptions{})
	if err != nil {
		t.Fatal(err)
	}
	var userInputs []string
	for _, message := range page.Messages {
		if message.Role == "user" {
			userInputs = append(userInputs, *message.Parts[0].Text)
		}
	}
	if len(userInputs) != 2 || userInputs[0] != "Return the fixture result." || userInputs[1] != "Explain the plan without resuming the goal." {
		t.Fatalf("internal goal prompts or duplicate inputs leaked into the real conversation: %q", userInputs)
	}
	g = run(engine.GoalControl{SessionID: created.SessionID, Action: "clear", RequestID: uuid.NewString(), ExpectedGoalID: g.ID, ExpectedGeneration: g.Generation})
	if g.Current {
		t.Fatal("clear did not remove current goal")
	}
}
