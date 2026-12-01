// [INPUT]: 使用真实引擎、测试模型网关、会话工具和设备计划库。
// [OUTPUT]: 验证本机与云电脑中定时工具的会话开关、页面修改、到期投递和手动运行。
// [POS]: 从模型发现工具到工作台进入结果会话的端到端回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"fmt"
	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/remote"
	"github.com/chaitin/MonkeyAI/runtime/internal/schedule"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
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
	for _, mode := range []string{remote.DesktopManaged, remote.Standalone} {
		t.Run(mode, func(t *testing.T) { checkChatScheduleEngine(t, bin, mode) })
	}
}

func checkChatScheduleEngine(t *testing.T, bin, mode string) {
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
			case -1:
				tool, arguments = "CronDelete", `{"id":"c10dc10d"}`
			case 0:
				if last := req.Messages[len(req.Messages)-1]; !strings.Contains(string(last.Content), "Deleted cron job c10dc10d") {
					t.Errorf("旧提醒删除失败：%.1000s", last.Content)
				}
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
				for _, item := range req.Tools {
					if strings.HasSuffix(item.Function.Name, "ScheduleWakeup") {
						t.Error("普通聊天暴露了自动跟进工具")
					}
				}
			case 7:
				tool, arguments = "mcp__desktop_schedules__ScheduleWakeup", `{"delay_seconds":180}`
			case 8:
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
					if s > 0 && item.Function.Name == "CronCreate" {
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
	options := engine.Options{Bin: bin}
	if mode == remote.DesktopManaged {
		options.Env = map[string]string{"OHMYAGENT_DISABLE_CRON": "1"}
	} else {
		// 旧提醒迁移覆盖需要引擎自带的 CronDelete，不继承宿主的禁用开关。
		options.Env = map[string]string{"OHMYAGENT_DISABLE_CRON": "0"}
	}
	a, auth := operationAppWithSessionDeps(t, cancelIntegrationCatalog{url: model.URL}, options, func(a *App, d *session.Deps) {
		a.scheduleKey = newScheduleKey()
		d.ScheduleTools = a.sessionScheduleTools
	}, access.SessionRead, access.SessionControl, access.FilesRead)
	a.opts.DeploymentMode = mode
	adoptScheduleIdentity(t, a)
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
	if mode == remote.Standalone {
		if err := a.sessions.CloseSession(ctx, sid); err != nil {
			t.Fatal(err)
		}
		// 重开一段确有旧提醒的聊天。之后两次输入使用同一个引擎会话实例。
		dir := filepath.Join(a.engine.EngineDir, "sessions", sid)
		data := fmt.Sprintf(`{"version":2,"jobs":[{"id":"c10dc10d","kind":"fixed","state":"waiting","cron":"15 9 * * *","prompt":"旧提醒","next_run_at":%q}]}`, time.Now().UTC().Add(24*time.Hour).Format(time.RFC3339))
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "cron.json"), []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
		step.Store(-2)
		ask("取消旧提醒 c10dc10d")
		if !a.sessions.EngineActive(sid) || a.usesLegacyReminderTools(sid, true) {
			t.Fatal("旧提醒未在当前会话清空")
		}
	}
	ask("创建提醒，到点在这段聊天里提醒我")
	checkScheduleSwitches(t, ctx, a, sid)
	page := newRemoteTestTransport()
	page.out = make(chan []byte, 256)
	var conn *jsonrpc.Conn
	var raw json.RawMessage
	if mode == remote.Standalone {
		conn, err = a.ConnectRemote(ctx, page, auth)
		if err != nil {
			t.Fatal(err)
		}
		raw = readCloudSchedule(t, a, auth, "list", nil)
	} else {
		conn = a.Connect(ctx, page, true)
		raw = page.call(t, "_monkeyai/schedules/list", map[string]any{}).Result
	}
	defer conn.Close()
	var plans []schedule.Plan
	if json.Unmarshal(raw, &plans) != nil || len(plans) != 1 || plans[0].OriginSession != sid {
		t.Fatalf("创建后页面列表：%s", raw)
	}
	p := plans[0]
	p.Prompt = "页面改过的指令"
	p.Clock = "10:30"
	reply := page.call(t, "_monkeyai/schedules/save", map[string]any{"id": p.ID, "revision": p.Revision, "enabled": true, "spec": p.Spec})
	if reply.Error != nil {
		t.Fatal(reply.Error)
	}
	ask("查询提醒")
	if mode == remote.Standalone {
		conn.Close()
	}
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
	if mode == remote.Standalone {
		// 关闭工作台后，云电脑仍可独立领取、投递并保存终态。
		for {
			runs, err := a.schedules.Runs(p.ID)
			if err != nil {
				t.Fatal(err)
			}
			if len(runs) == 1 && runs[0].Status == "completed" {
				break
			}
			select {
			case <-ctx.Done():
				t.Fatal("关闭工作台后任务未完成", runs)
			case <-time.After(20 * time.Millisecond):
			}
		}
		page = newRemoteTestTransport()
		page.out = make(chan []byte, 256)
		conn, err = a.ConnectRemote(ctx, page, auth)
		if err != nil {
			t.Fatal(err)
		}
		defer conn.Close()
		var history []schedule.Run
		raw := readCloudSchedule(t, a, auth, "runs", map[string]any{"id": p.ID})
		if json.Unmarshal(raw, &history) != nil || len(history) != 1 || history[0].Session != sid || history[0].Status != "completed" {
			t.Fatalf("重连后缺少运行记录：%s", raw)
		}
	} else {
		waitFinished(p.ID)
	}
	ask("检查构建")
	loop := p
	loop.ID, loop.Rule, loop.At = uuid.NewString(), "adaptive", time.Now().Add(time.Minute).UnixMilli()
	loop.StartDate, loop.EndDate, loop.Next = "", "", loop.At
	if err = a.schedules.Save(loop.ID, 0, loop.Spec, true, time.Now()); err != nil {
		t.Fatal(err)
	}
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
	if _, err = a.chatSchedule(ctx, "other", "auto", "", "CronDelete", chatScheduleInput{ID: loop.ID, Revision: updated.Revision}); err == nil {
		t.Fatal("其他对话可以删除本对话的任务")
	}
	if _, err = a.chatSchedule(ctx, sid, "auto", "", "CronDelete", chatScheduleInput{ID: loop.ID, Revision: updated.Revision}); err != nil {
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

func checkScheduleSwitches(t *testing.T, ctx context.Context, a *App, sid string) {
	t.Helper()
	const server = "desktop_schedules"
	enabled, disabled := true, false
	for _, step := range []struct {
		change                     store.PreferenceChange
		serverOn, listOn, createOn bool
	}{
		{store.PreferenceChange{Kind: "mcp_tool", Server: server, Name: "CronList", Enabled: &disabled}, true, false, true},
		{store.PreferenceChange{Kind: "resource", ID: "mcp/" + server, Enabled: &disabled}, false, false, false},
		{store.PreferenceChange{Kind: "resource", ID: "mcp/" + server, Enabled: &enabled}, true, false, true},
		{store.PreferenceChange{Kind: "mcp_tool", Server: server, Name: "CronList", Enabled: &enabled}, true, true, true},
	} {
		if _, err := a.sessions.ChangeResources(ctx, sid, step.change, nil); err != nil {
			t.Fatal(err)
		}
		deadline := time.Now().Add(4 * time.Second)
		for {
			snapshot, err := a.engine.ListResources(ctx, sid)
			if err != nil {
				t.Fatal(err)
			}
			var serverSeen, serverOn, listOn, createOn bool
			for _, item := range snapshot.Items {
				switch item.ID {
				case "mcp-server/" + server:
					serverSeen, serverOn = true, item.Enabled
				case "mcp-tool/" + server + "/CronList":
					listOn = item.Available
				case "mcp-tool/" + server + "/CronCreate":
					createOn = item.Available
				case "builtin-tool/CronCreate", "builtin-tool/CronList":
					if item.Available {
						t.Fatalf("切换设备连接器时启用了原生工具 %s", item.Name)
					}
				}
			}
			if serverSeen && serverOn == step.serverOn && listOn == step.listOn && createOn == step.createOn {
				break
			}
			if time.Now().After(deadline) {
				t.Fatalf("%+v 后引擎状态不符：连接器=%t, CronList=%t, CronCreate=%t", step.change, serverOn, listOn, createOn)
			}
			time.Sleep(20 * time.Millisecond)
		}
	}
}
