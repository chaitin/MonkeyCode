package app

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/remote"
	"github.com/chaitin/MonkeyAI/runtime/internal/schedule"
	"github.com/google/uuid"
)

func TestSavedReminderRunsWithoutHumanOrNestedSchedule(t *testing.T) {
	bin := os.Getenv("MONKEYAI_TEST_SCHEDULE_ENGINE")
	if bin == "" {
		t.Skip("requires local engine binary")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 35*time.Second)
	defer cancel()
	var requests atomic.Int32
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
		// 标题等辅助请求也没有工具；只禁止定时任务专属的材料复评。
		if len(req.Tools) == 0 && (strings.Contains(string(req.Messages), "本轮交付验收者") || strings.Contains(string(req.Messages), "只读条件制定者")) {
			t.Error("不应向模型发送定时验收请求")
		}
		delta := map[string]any{"role": "assistant", "content": "该看盘了"}
		finish := "stop"
		if len(req.Tools) > 0 {
			requests.Add(1)
			if !strings.Contains(string(req.Messages), "已保存计划的一次执行") {
				t.Error("缺少执行上下文")
			}
			codeMode := false
			for _, tool := range req.Tools {
				switch tool.Function.Name {
				case "AskUserQuestion", "CronCreate", "ScheduleWakeup":
					t.Errorf("暴露了 %s", tool.Function.Name)
				case "ExecuteCode":
					codeMode = true
				}
			}
			var messages []struct {
				Role    string
				Content json.RawMessage
			}
			_ = json.Unmarshal(req.Messages, &messages)
			if len(messages) > 0 && messages[len(messages)-1].Role == "tool" {
				if !strings.Contains(string(messages[len(messages)-1].Content), "NO_INTERACTIVE_TOOLS") {
					t.Errorf("计划仍能使用交互或预约工具：%.800s", messages[len(messages)-1].Content)
				}
			} else if codeMode {
				args, _ := json.Marshal(map[string]string{"code": `text(["AskUserQuestion","CronCreate","ScheduleWakeup"].some(k => typeof tools[k] === "function") ? "UNEXPECTED_TOOLS" : "NO_INTERACTIVE_TOOLS")`})
				delta = map[string]any{"role": "assistant", "tool_calls": []any{map[string]any{"index": 0, "type": "function", "id": "probe", "function": map[string]string{"name": "ExecuteCode", "arguments": string(args)}}}}
				finish = "tool_calls"
			}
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
	a.registerSchedules()
	wire := newRemoteTestTransport()
	conn := a.Connect(ctx, wire, true)
	defer conn.Close()
	id := uuid.NewString()
	spec := schedule.Spec{Name: "行情", Prompt: "提醒我看盘", Rule: "daily", Clock: time.Now().UTC().Add(time.Hour).Format("15:04"), Zone: "UTC", Effort: "default", Model: "fixture", Notice: "all"}
	if reply := wire.call(t, "_monkeyai/schedules/save", map[string]any{"id": id, "revision": 0, "spec": spec, "enabled": true}); reply.Error != nil {
		t.Fatal(reply.Error)
	}
	plans, err := a.schedules.Plans()
	if err != nil || len(plans) != 1 || plans[0].Next <= time.Now().UnixMilli() || requests.Load() != 0 {
		t.Fatal("界面保存未独立建好计划", plans, err)
	}
	if err := a.schedules.Register(time.UnixMilli(plans[0].Next)); err != nil {
		t.Fatal(err)
	}
	if err := a.dispatchSchedules(); err != nil {
		t.Fatal(err)
	}
	for {
		select {
		case <-ctx.Done():
			t.Fatal("没有收到提醒通知")
		case b := <-wire.out:
			var event struct {
				Method string
				Params struct{ ID, Plan, Session, Body, Status string }
			}
			if err := json.Unmarshal(b, &event); err != nil {
				t.Fatal(err)
			}
			if event.Method == "_monkeyai/session/question" || event.Method == "session/request_permission" {
				t.Fatal("任务等待用户输入", event.Method)
			}
			if event.Method != "_monkeyai/schedules/finished" {
				continue
			}
			n := event.Params
			if n.Plan != id || n.Body != "该看盘了" || n.Status != "completed" || n.Session == "" {
				t.Fatalf("错误的到点通知：%+v", n)
			}
			info, err := a.store.Get(n.Session)
			if err != nil || info.Mode != "bypassPermissions" {
				t.Fatal("任务未免审批运行", err)
			}
			runs, err := a.schedules.Runs(id)
			if err != nil || len(runs) != 1 || runs[0].Manual || runs[0].ID != n.ID {
				t.Fatal(runs, err)
			}
			plans, err = a.schedules.Plans()
			if err != nil || len(plans) != 1 || requests.Load() == 0 {
				t.Fatal("任务未执行或重复创建", plans, err)
			}
			return
		}
	}
}
