package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/remote"
	"github.com/chaitin/MonkeyAI/runtime/internal/schedule"
	"github.com/google/uuid"
)

func TestTwoWaitingSchedulesAllowIndependentRun(t *testing.T) {
	bin := os.Getenv("MONKEYAI_TEST_SCHEDULE_ENGINE")
	if bin == "" {
		t.Skip("requires local engine binary")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 35*time.Second)
	defer cancel()
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Stream   bool
			Tools    []struct{ Function struct{ Name string } }
			Messages json.RawMessage
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			http.Error(w, err.Error(), 400)
			return
		}
		if !req.Stream {
			w.Header().Set("Content-Type", "application/json")
			io.WriteString(w, `{"choices":[{"message":{"content":"测试"}}]}`)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		delta := map[string]any{"role": "assistant", "content": "完成"}
		finish := "stop"
		// 验证结束后关闭隔离运行时会主动撤回提问。模型可收到撤回结果，不应再次发起提问。
		if ctx.Err() == nil && len(req.Tools) > 0 && strings.Contains(string(req.Messages), "WAIT_FOR_HUMAN_TEST") {
			name := ""
			args := `{"questions":[{"header":"确认","question":"请选择下一步","multiSelect":false,"options":[{"label":"继续","description":"继续本轮"},{"label":"返回","description":"返回"}]}]}`
			for _, tool := range req.Tools {
				if tool.Function.Name == "AskUserQuestion" {
					name = "AskUserQuestion"
					break
				}
				if tool.Function.Name == "ExecuteCode" {
					name = "ExecuteCode"
				}
			}
			if name == "ExecuteCode" {
				wrapper, _ := json.Marshal(map[string]string{"code": "text((await tools.AskUserQuestion(" + args + ")).content)"})
				args = string(wrapper)
			}
			if name == "" {
				t.Errorf("引擎未提供提问入口: %v", req.Tools)
				return
			}
			var messages []struct {
				Role    string
				Content json.RawMessage
			}
			_ = json.Unmarshal(req.Messages, &messages)
			if len(messages) > 0 && messages[len(messages)-1].Role == "tool" {
				t.Errorf("提问未挂起: %.800s", messages[len(messages)-1].Content)
				w.Write([]byte("data: [DONE]\n\n"))
				return
			}
			delta = map[string]any{"role": "assistant", "tool_calls": []any{map[string]any{"index": 0, "type": "function", "id": "ask-human", "function": map[string]string{"name": name, "arguments": args}}}}
			finish = "tool_calls"
		}
		for _, choice := range []any{map[string]any{"index": 0, "delta": delta, "finish_reason": nil}, map[string]any{"index": 0, "delta": map[string]any{}, "finish_reason": finish}} {
			b, _ := json.Marshal(map[string]any{"choices": []any{choice}})
			fmt.Fprintf(w, "data: %s\n\n", b)
		}
		io.WriteString(w, "data: [DONE]\n\n")
	}))
	t.Cleanup(model.Close)
	a, _ := operationAppWithEngine(t, cancelIntegrationCatalog{url: model.URL}, engine.Options{Bin: bin}, access.SessionRead)
	a.opts.DeploymentMode = remote.DesktopManaged
	a.opts.MachineID = "device"
	a.opts.ServerURL = model.URL
	a.opts.UserID = "fixture"
	a.identity = identity.New(identity.Options{ServerURL: model.URL, ProfileDir: a.opts.ProfileDir, UserID: "fixture", Ephemeral: true, Log: func(s string) { t.Log(s) }})
	if err := a.identity.Adopt(&identity.Credentials{Server: model.URL, UserID: "fixture", Tokens: &identity.TokenSet{AccessToken: "fixture"}}); err != nil {
		t.Fatal(err)
	}
	a.startSchedules()
	enqueue := func(prompt string) string {
		t.Helper()
		id := uuid.NewString()
		spec := schedule.Spec{Name: prompt, Prompt: prompt, Rule: "daily", Zone: "UTC", Clock: "09:00", Model: "fixture", Effort: "default", Notice: "none", NewChat: true}
		if err := a.schedules.Save(id, 0, spec, false, time.Now()); err != nil {
			t.Fatal(err)
		}
		if err := a.schedules.Manual(id, uuid.NewString(), time.Now()); err != nil {
			t.Fatal(err)
		}
		return id
	}
	wait := func(id string, predicate func(schedule.Run) bool) {
		t.Helper()
		tick := time.NewTicker(50 * time.Millisecond)
		defer tick.Stop()
		for {
			rows, err := a.schedules.Runs(id)
			if err != nil {
				t.Fatal(err)
			}
			if len(rows) == 1 && predicate(rows[0]) {
				return
			}
			select {
			case <-ctx.Done():
				t.Fatalf("未等到预期状态: %+v，待决类型 %s", rows, a.sessions.PendingKind(rows[0].Session))
			case <-tick.C:
			}
		}
	}
	first, second := enqueue("WAIT_FOR_HUMAN_TEST A"), enqueue("WAIT_FOR_HUMAN_TEST B")
	waiting := func(r schedule.Run) bool {
		return r.Status == "running" && r.Session != "" && a.sessions.PendingKind(r.Session) == "question"
	}
	wait(first, waiting)
	wait(second, waiting)
	third := enqueue("直接完成")
	wait(third, func(r schedule.Run) bool { return r.Status == "completed" })
	for _, id := range []string{first, second} {
		wait(id, waiting)
		if !errors.Is(a.schedules.Manual(id, uuid.NewString(), time.Now()), schedule.Conflict) {
			t.Fatal("waiting plan admitted a second run")
		}
	}
}
