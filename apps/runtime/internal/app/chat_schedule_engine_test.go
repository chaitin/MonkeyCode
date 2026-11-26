package app

import (
	"context"
	"encoding/json"
	"fmt"
	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/remote"
	"github.com/chaitin/MonkeyAI/runtime/internal/schedule"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	"github.com/google/uuid"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// 模型只返回预定的工具调用；引擎、工具发现、HTTP、会话执行和 SQLite 均为真实本机路径。
func TestChatScheduleThroughEngine(t *testing.T) {
	bin := os.Getenv("MONKEYAI_TEST_SCHEDULE_ENGINE")
	if bin == "" {
		t.Skip("需要本机引擎")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 40*time.Second)
	defer cancel()
	var step atomic.Int32
	var loadedAt atomic.Int32
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Stream   bool
			Tools    []struct{ Function struct{ Name string } }
			Messages []struct {
				Role    string
				Content json.RawMessage
			}
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Error(err)
			return
		}
		if !req.Stream {
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, `{"choices":[{"message":{"content":"测试"}}]}`)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		delta := map[string]any{"content": "已执行"}
		finish := "stop"
		if len(req.Tools) > 0 {
			s := step.Add(1)
			var tool, arguments string
			switch s {
			case 1:
				day := time.Now().UTC().AddDate(0, 0, 1).Format(time.DateOnly)
				tool, arguments = "mcp__desktop_schedules__CronCreate", fmt.Sprintf(`{"rule":"daily","clock":"09:30","startDate":%q,"endDate":%q,"recurring":false,"zone":"UTC","prompt":"提醒我看构建","new_chat":false}`, day, day)
			case 2:
				if last := req.Messages[len(req.Messages)-1]; !strings.Contains(string(last.Content), "next_run_at") {
					t.Errorf("创建工具回执：%.1200s", last.Content)
				}
			case 3:
				tool, arguments = "mcp__desktop_schedules__CronList", "{}"
			case 4:
				if last := req.Messages[len(req.Messages)-1]; !strings.Contains(string(last.Content), "页面改过的指令") {
					t.Errorf("查询未读到页面修改：%.1200s", last.Content)
				}
			case 6:
				tool, arguments = "mcp__desktop_schedules__ScheduleWakeup", `{"prompt":"检查构建","delay_seconds":60}`
			case 8:
				tool, arguments = "mcp__desktop_schedules__ScheduleWakeup", `{"delay_seconds":180}`
			case 7, 9:
				if last := req.Messages[len(req.Messages)-1]; !strings.Contains(string(last.Content), "next_run_at") {
					t.Errorf("跟进工具回执：%.1000s", last.Content)
				}
			}
			if tool != "" {
				found := false
				for _, item := range req.Tools {
					if item.Function.Name == tool {
						found = true
					}
					if item.Function.Name == "CronCreate" {
						t.Error("暴露了旧计时器")
					}
				}
				if !found {
					if loadedAt.Swap(s) == s {
						t.Errorf("加载后仍缺少工具 %s", tool)
					} else {
						args, _ := json.Marshal(map[string][]string{"ids": {tool}})
						tool, arguments = "ToolLoad", string(args)
						step.Add(-1)
					}
				}
				delta = map[string]any{"tool_calls": []any{map[string]any{"index": 0, "id": fmt.Sprint("call", s), "type": "function", "function": map[string]string{"name": tool, "arguments": arguments}}}}
				finish = "tool_calls"
			}
		}
		for _, choice := range []any{map[string]any{"index": 0, "delta": delta, "finish_reason": nil}, map[string]any{"index": 0, "delta": map[string]any{}, "finish_reason": finish}} {
			b, _ := json.Marshal(map[string]any{"choices": []any{choice}})
			fmt.Fprintf(w, "data: %s\n\n", b)
		}
		io.WriteString(w, "data: [DONE]\n\n")
	}))
	defer model.Close()
	a, _ := operationAppWithSessionDeps(t, cancelIntegrationCatalog{url: model.URL}, engine.Options{Bin: bin, Env: map[string]string{"OHMYAGENT_DISABLE_CRON": "1"}}, func(a *App, d *session.Deps) {
		a.scheduleKey = newScheduleKey()
		d.ScheduleTools = a.sessionScheduleTools
	}, access.SessionRead)
	a.opts.DeploymentMode = remote.DesktopManaged
	a.opts.MachineID = "fixture"
	a.opts.UserID = "fixture"
	a.opts.ServerURL = model.URL
	a.identity = identity.New(identity.Options{ServerURL: model.URL, UserID: "fixture", Ephemeral: true, ProfileDir: a.opts.ProfileDir, Log: func(string) {}})
	if err := a.identity.Adopt(&identity.Credentials{Server: model.URL, UserID: "fixture", Tokens: &identity.TokenSet{AccessToken: "fixture"}}); err != nil {
		t.Fatal(err)
	}
	a.startSchedules()
	a.registerSchedules()
	gateway := httptest.NewServer(http.HandlerFunc(a.ScheduleHTTP))
	defer gateway.Close()
	a.AttachHTTP(gateway.URL, nil)
	created, err := a.sessions.NewSession(ctx, "", map[string]any{"mode": "bypassPermissions", "model": "fixture"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	sid := created["sessionId"].(string)
	ask := func(prompt string) {
		t.Helper()
		_, e := a.sessions.Prompt(ctx, sid, []map[string]any{{"type": "text", "text": prompt}}, nil)
		if e != nil {
			t.Fatal(e)
		}
	}
	ask("创建提醒，到点在这段聊天里提醒我")
	page := newRemoteTestTransport()
	page.out = make(chan []byte, 256)
	conn := a.Connect(ctx, page, true)
	defer conn.Close()
	reply := page.call(t, "_monkeyai/schedules/list", map[string]any{})
	var plans []schedule.Plan
	if json.Unmarshal(reply.Result, &plans) != nil || len(plans) != 1 || plans[0].OriginSession != sid {
		t.Fatalf("创建后页面列表：%s", reply.Result)
	}
	p := plans[0]
	p.Prompt = "页面改过的指令"
	p.Clock = "10:30"
	reply = page.call(t, "_monkeyai/schedules/save", map[string]any{"id": p.ID, "revision": p.Revision, "enabled": true, "spec": p.Spec})
	if reply.Error != nil {
		t.Fatal(reply.Error)
	}
	ask("查询提醒")
	if err := a.schedules.Register(time.UnixMilli(p.Next).Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	if err := a.dispatchSchedules(); err != nil {
		t.Fatal(err)
	}
	waitFinished := func(plan string) {
		t.Helper()
		for {
			select {
			case <-ctx.Done():
				t.Fatal(ctx.Err())
			case b := <-page.out:
				var ev struct {
					Method string
					Params struct{ Status, Session, Plan string }
				}
				_ = json.Unmarshal(b, &ev)
				if ev.Method == "_monkeyai/schedules/finished" {
					if ev.Params.Plan != plan || ev.Params.Session != sid || ev.Params.Status != "completed" {
						t.Fatalf("原聊天投递：%s", b)
					}
					return
				}
			}
		}
	}
	waitFinished(p.ID)
	ask("持续检查构建")
	plans, err = a.schedules.Plans()
	if err != nil || len(plans) != 2 || plans[0].Rule != "adaptive" {
		t.Fatalf("自动跟进未落盘：%+v %v", plans, err)
	}
	loop := plans[0]
	if err = a.schedules.Register(time.UnixMilli(loop.At)); err != nil {
		t.Fatal(err)
	}
	if err = a.dispatchSchedules(); err != nil {
		t.Fatal(err)
	}
	waitFinished(loop.ID)
	updated, err := a.schedules.Plan(loop.ID)
	if err != nil || updated.Next <= loop.Next || updated.Revision != loop.Revision+1 {
		t.Fatal("没有续约原跟进任务", updated, err)
	}
	if _, err = a.chatSchedule("other", "auto", "", "CronDelete", chatScheduleInput{ID: loop.ID, Revision: updated.Revision}); err == nil {
		t.Fatal("其他对话可以删除本对话的任务")
	}
	if _, err = a.chatSchedule(sid, "auto", "", "CronDelete", chatScheduleInput{ID: loop.ID, Revision: updated.Revision}); err != nil {
		t.Fatal(err)
	}
	plans, err = a.schedules.Plans()
	if err != nil || len(plans) != 1 {
		t.Fatal("取消后仍可见", plans, err)
	}
	// 任务仍配置为回原聊天：手动试跑只能打开本次的新聊天，不得改计划。
	before := plans[0]
	if before.NewChat || before.OriginSession != sid {
		t.Fatal("测试需要回原聊天的任务")
	}
	key := uuid.NewString()
	response, notices := fileProjectionRPC(t, page, "_monkeyai/schedules/run", map[string]any{"id": p.ID, "requestId": key})
	var receipt schedule.Run
	if json.Unmarshal(response.Result, &receipt) != nil || receipt.ID != key || !receipt.Manual {
		t.Fatalf("立即执行回执：%s", response.Result)
	}
	var readyID string
	checkReady := func(method string, params json.RawMessage) {
		if method != "_monkeyai/schedules/sessionReady" {
			return
		}
		var n struct{ ID, Plan, Session string }
		if json.Unmarshal(params, &n) != nil || n.ID != key || n.Plan != p.ID || n.Session == "" || n.Session == sid {
			t.Fatalf("手动跳转目标错误：%s", params)
		}
		readyID = n.Session
	}
	for _, n := range notices {
		checkReady(n.Method, n.Params)
	}
	for readyID == "" {
		select {
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		case data := <-page.out:
			var n struct {
				Method string
				Params json.RawMessage
			}
			if err := json.Unmarshal(data, &n); err != nil {
				t.Fatal(err)
			}
			checkReady(n.Method, n.Params)
		}
	}
	after, err := a.schedules.Plan(p.ID)
	if err != nil || after.Revision != before.Revision || after.Next != before.Next || after.NewChat || after.OriginSession != sid {
		t.Fatal("手动执行改动了计划", after, err)
	}
	saved, err := a.schedules.RunReceipt(p.ID, key)
	if err != nil || saved.Session != readyID {
		t.Fatal("运行记录与实际跳转不一致", saved, err)
	}
}
