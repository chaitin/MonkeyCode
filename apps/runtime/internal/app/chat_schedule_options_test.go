// [INPUT]: 依赖聊天工具目录、来源会话、可控制访问结果的知识库网关和临时计划库。
// [OUTPUT]: 验证创建与修改的参数、知识库选择回执和投递前资源匹配。
// [POS]: 模型工具契约与计划存储的回归入口。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/knowledge"
	"github.com/chaitin/MonkeyAI/runtime/internal/schedule"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
)

func TestChatPlanEditorParametersRoundTrip(t *testing.T) {
	bin, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	a, _ := operationAppWithEngine(t, scheduleChoiceCatalog{}, engine.Options{Bin: bin}, access.SessionRead)
	db, err := schedule.OpenWithDeviceZone(t.TempDir(), "device", a.deviceScheduleZone)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a.schedules = db
	cwd := t.TempDir()
	sid := uuid.NewString()
	_, err = a.store.Create(&store.SessionInfo{ID: sid, Cwd: cwd, Mode: "auto", Status: "created"})
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(cwd, "note.txt"), []byte("任务附件"), 0600); err != nil {
		t.Fatal(err)
	}
	call := func(tool string, args map[string]any) (any, error) {
		raw, e := json.Marshal(args)
		if e != nil {
			return nil, e
		}
		if e = validateToolArgs(false, tool, raw); e != nil {
			return nil, e
		}
		var in chatScheduleInput
		if e = json.Unmarshal(raw, &in); e != nil {
			return nil, e
		}
		return a.chatSchedule(t.Context(), sid, "auto", "", tool, in)
	}
	t.Run("新任务使用设备时区，明确指定优先，已有任务不改期", func(t *testing.T) {
		previous := a.opts.Device.Timezone
		t.Cleanup(func() { a.opts.Device.Timezone = previous })
		a.opts.Device.Timezone = "Asia/Shanghai"
		args := map[string]any{"rule": "daily", "clock": "09:00", "startDate": "2099-11-27", "prompt": "整理日报"}
		for _, zone := range []string{"Asia/Shanghai", "UTC"} {
			wantNext := "2099-11-27T09:00:00+08:00"
			if zone == "UTC" {
				args["zone"] = zone
				wantNext = "2099-11-27T09:00:00Z"
			}
			out, err := call("CronCreate", args)
			if err != nil {
				t.Fatal(err)
			}
			job := out.(map[string]any)
			if job["zone"] != zone || job["next_run_at"] != wantNext {
				t.Fatal(job)
			}
		}
		before, err := db.Plans()
		if err != nil {
			t.Fatal(err)
		}
		if _, err := call("ScheduleWakeup", map[string]any{"delay_seconds": 60, "prompt": "检查进度"}); err == nil {
			t.Fatal("暴露了自动跟进创建入口")
		}
		for _, bad := range []map[string]any{{"rule": "adaptive"}, {"stopWhen": "CI 通过"}} {
			input := maps.Clone(args)
			maps.Copy(input, bad)
			if _, err := call("CronCreate", input); err == nil {
				t.Fatal("接受了不支持的配置", bad)
			}
		}
		after, err := db.Plans()
		if err != nil || len(after) != len(before) {
			t.Fatal("失败调用写入了任务", err)
		}
		interval := maps.Clone(args)
		interval["rule"] = "interval:5m"
		out, err := call("CronCreate", interval)
		if err != nil {
			t.Fatal(err)
		}
		job := out.(map[string]any)
		p, err := db.Plan(job["id"].(string))
		if err != nil {
			t.Fatal(err)
		}
		if p.Rule != "interval:5m" {
			t.Fatal(p)
		}
		// 模拟升级前已保存的跟进任务。
		p.ID, p.Rule, p.Zone, p.NewChat, p.At = uuid.NewString(), "adaptive", "Asia/Shanghai", false, time.Now().Add(time.Hour).UnixMilli()
		p.StartDate = ""
		if err := db.Save(p.ID, 0, p.Spec, true, time.Now()); err != nil {
			t.Fatal(err)
		}
		a.opts.Device.Timezone = "America/New_York"
		out, err = call("CronUpdate", map[string]any{"id": p.ID, "revision": p.Revision, "name": "再查进度"})
		if err != nil {
			t.Fatal(err)
		}
		updated := out.(map[string]any)
		next, err := time.Parse(time.RFC3339, updated["next_run_at"].(string))
		if err != nil || updated["zone"] != p.Zone || updated["displayZone"] != "America/New_York" || updated["at"] != p.At || next.Unix() != p.At/1000 {
			t.Fatal(updated)
		}
		delete(args, "zone")
		newJob, err := call("CronCreate", args)
		if err != nil || newJob.(map[string]any)["next_run_at"] != "2099-11-27T09:00:00-05:00" {
			t.Fatal(newJob, err)
		}
	})
	res, err := call("CronCreate", map[string]any{"rule": "weekdays", "clock": "09:00", "zone": "Asia/Shanghai", "name": "工作日", "prompt": "整理附件", "new_chat": true, "model": "kimi", "effort": "high", "color": "#123456", "attachments": []map[string]string{{"name": "note.txt", "uri": "workspace:note.txt"}}})
	if err != nil {
		t.Fatal(err)
	}
	id := res.(map[string]any)["id"].(string)
	t.Run("新聊天指定知识库并在暂停时修改", func(t *testing.T) {
		const kb = "aaaa0000-0000-4000-8000-000000000001"
		a.knowledge = knowledge.New(func(_ context.Context, id string) (map[string]any, error) {
			return map[string]any{"id": id, "enabled": id == kb}, nil
		}, "")
		ids := []string{strings.ToUpper(kb), kb}
		choices := []map[string]any{{"kind": "knowledge_selection", "ids": ids}, {"kind": "builtin_tool", "name": "Grep", "enabled": false}}
		for _, tool := range []string{"CronCreate", "CronUpdate"} {
			raw, err := json.Marshal(chatPlanTool(tool).InputSchema["properties"].(map[string]any)["resources"])
			if err != nil || !strings.Contains(string(raw), `"knowledge_selection"`) || !strings.Contains(string(raw), "kb_list") {
				t.Fatal(tool, string(raw), err)
			}
		}
		res, err := call("CronCreate", map[string]any{"prompt": "写入百智云", "rule": "daily", "clock": "09:00", "zone": "UTC", "resources": choices})
		if err != nil {
			t.Fatal(err)
		}
		id := res.(map[string]any)["id"].(string)
		plan, err := db.Plan(id)
		if err != nil || !plan.NewChat {
			t.Fatal(plan, err)
		}
		expertKB := uuid.NewString()
		prefs := store.ResourcePreferences{KnowledgeBaseIDs: []string{kb, expertKB}, RequiredKnowledgeIDs: []string{expertKB}, UserKnowledgeIDs: []string{kb}, BuiltinTools: store.ToolFilter{Blacklist: []string{"Grep"}}}
		if !sameResources(&prefs, plan.Resources) {
			t.Fatal("选库和工具均已生效，却无法投递", plan.Resources)
		}
		prefs.UserKnowledgeIDs = nil
		if sameResources(&prefs, plan.Resources) {
			t.Fatal("缺少指定用户选库仍可投递")
		}
		for _, bad := range []map[string]any{
			{"new_chat": false, "resources": choices},
			{"resources": []map[string]any{{"kind": "knowledge_base", "ids": ids}}},
			{"resources": []map[string]any{{"kind": "knowledge_selection", "id": kb}}},
			{"resources": []map[string]any{{"kind": "knowledge_selection", "ids": []string{"百智云"}}}},
			{"resources": []map[string]any{{"kind": "knowledge_selection", "ids": []string{uuid.NewString()}}}},
			{"resources": []map[string]any{{"kind": "resource", "id": kb, "enabled": true}}},
			{"resources": []map[string]any{{"kind": "resource", "id": store.ConnectorEnabledKey(store.KnowledgeBaseConnectorID), "enabled": true}}},
			{"resources": []map[string]any{{"kind": "resource", "id": "knowledge/百智云", "enabled": true}}},
			{"resources": []map[string]any{{"kind": "builtin_tool", "name": "mcp__read", "enabled": false}, {"kind": "builtin_tool", "name": "mcp__read", "enabled": true}}},
			{"resources": []map[string]any{{"kind": "knowledge_selection", "ids": ids}, {"kind": "knowledge_selection", "ids": []string{}}}},
		} {
			bad["id"], bad["revision"] = id, 1
			if _, err := call("CronUpdate", bad); err == nil {
				t.Fatal("错误选库应拒绝", bad)
			}
		}
		a.knowledge = nil // 暂停或清空选库时无需查询账号知识库。
		res, err = call("CronUpdate", map[string]any{"id": id, "revision": 1, "enabled": false})
		if err != nil {
			t.Fatal(err)
		}
		changes := res.(map[string]any)["resources"].([]store.PreferenceChange)
		if len(changes) != 2 || !reflect.DeepEqual(changes[0].IDs, []string{kb}) {
			t.Fatal("暂停丢失资源", changes)
		}
		changes[0].IDs = []string{}
		res, err = call("CronUpdate", map[string]any{"id": id, "revision": 2, "resources": changes})
		if err != nil {
			t.Fatal(err)
		}
		plan, err = db.Plan(id)
		if sameResources(&prefs, plan.Resources) {
			t.Fatal("清空选库后仍可投递到保留旧库的会话")
		}
		prefs.KnowledgeBaseIDs = []string{expertKB}
		if err != nil || plan.Enabled || !strings.Contains(plan.Resources, `"ids":[]`) || !sameResources(&prefs, plan.Resources) {
			t.Fatal(plan, err)
		}
	})
	t.Run("多步正文在保存时逐行编号", func(t *testing.T) {
		steps := []string{"核对收件人。", "发送消息“早上好”。", "检查回执中的消息 ID。"}
		want := "1. 核对收件人。\n2. 发送消息“早上好”。\n3. 检查回执中的消息 ID。"
		out, err := call("CronCreate", map[string]any{"steps": steps, "zone": "UTC", "rule": "daily", "clock": "09:00"})
		if err != nil {
			t.Fatal(err)
		}
		job := out.(map[string]any)
		saved, err := db.Plan(job["id"].(string))
		if err != nil || saved.Prompt != want || job["prompt"] != want {
			t.Fatal(saved.Prompt, job, err)
		}
		for _, invalid := range []map[string]any{{"steps": steps, "prompt": "另一段正文"}, {"steps": []string{"第一步", " "}}, {"steps": []string{}}} {
			invalid["id"], invalid["revision"] = saved.ID, saved.Revision
			if _, err := call("CronUpdate", invalid); err == nil {
				t.Fatalf("接受了无效步骤：%v", invalid)
			}
		}
		out, err = call("CronUpdate", map[string]any{"id": saved.ID, "revision": saved.Revision, "steps": steps[:2]})
		if err != nil {
			t.Fatal(err)
		}
		if got := out.(map[string]any)["prompt"]; got != strings.Join(strings.Split(want, "\n")[:2], "\n") {
			t.Fatal(got)
		}
	})
	p, err := db.Plan(id)
	if err != nil || p.Rule != "weekdays" || p.Clock != "09:00" || p.Color != "#123456" || len(p.Attachments) != 1 || p.OriginSession != sid || p.Model != "kimi" || p.Notice != "all" || p.ExpiresAt != 0 {
		t.Fatal(p, err)
	}
	_, err = call("CronUpdate", map[string]any{"id": id, "revision": 1, "name": "改名", "color": ""})
	if err != nil {
		t.Fatal(err)
	}
	p2, err := db.Plan(id)
	if err != nil || p2.Next != p.Next || p2.Model != p.Model || p2.Effort != "high" || p2.Attachments[0].URI != p.Attachments[0].URI || p2.Color != "" {
		t.Fatal(p2, err)
	}
	for _, bad := range []map[string]any{{"effort": "invalid"}, {"attachments": []map[string]string{{"name": "outside", "uri": "workspace:../outside"}}}, {"runMode": "bypassPermissions"}} {
		bad["id"], bad["revision"] = id, 2
		if _, err = call("CronUpdate", bad); err == nil {
			t.Fatal("应拒绝错误设置", bad)
		}
	}
	_, err = call("CronUpdate", map[string]any{"id": id, "revision": 2, "rule": "interval:15m", "startDate": "2099-01-01", "endDate": "2099-12-31", "clock": "10:00", "attachments": []any{}, "enabled": false})
	if err != nil {
		t.Fatal(err)
	}
	p2, err = db.Plan(id)
	if err != nil || p2.Rule != "interval:15m" || p2.EndDate != "2099-12-31" || p2.Enabled || len(p2.Attachments) != 0 || p2.NewChat != true {
		t.Fatal(p2, err)
	}
	args := map[string]any{"rule": "weekdays", "clock": "09:00", "zone": "Asia/Shanghai", "prompt": "起床"}
	res, err = call("CronCreate", args)
	if err != nil {
		t.Fatal(err)
	}
	defaultPlan, err := db.Plan(res.(map[string]any)["id"].(string))
	if err != nil || !defaultPlan.NewChat {
		t.Fatal("未指定去向的新任务应每次新开聊天", defaultPlan, err)
	}
	args["newChat"] = false
	res, err = call("CronCreate", args)
	if err != nil {
		t.Fatal(err)
	}
	id = res.(map[string]any)["id"].(string)
	if _, err = call("CronUpdate", map[string]any{"id": id, "revision": 1, "clock": "10:30"}); err != nil {
		t.Fatal(err)
	}
	p, err = db.Plan(id)
	if err != nil || p.Rule != "weekdays" || p.Clock != "10:30" || p.ExpiresAt != 0 || p.NewChat {
		t.Fatal(p, err)
	}
	t.Run("普通任务不能使用页面没有的入口，旧规则仍可修正", func(t *testing.T) {
		bad := []map[string]any{{"rule": "cron:0 9 * * *"}, {"cron": "0 9 * * *"}, {"notice": "none"}, {"ongoing": false}, {"expiresAt": 0}, {"endClock": "17:00"}, {"recurring": true}, {"rule": "interval:0h"}, {"rule": "unknown"}, {"name": strings.Repeat("字", 49)}}
		before, err := db.Plans()
		if err != nil {
			t.Fatal(err)
		}
		for _, patch := range bad {
			create := map[string]any{"rule": "daily", "clock": "09:00", "zone": "UTC", "prompt": "检查"}
			maps.Copy(create, patch)
			if _, err := call("CronCreate", create); err == nil {
				t.Fatalf("错误创建被接受 %v", patch)
			}
			update := map[string]any{"id": p.ID, "revision": p.Revision}
			maps.Copy(update, patch)
			if _, err := call("CronUpdate", update); err == nil {
				t.Fatalf("错误修改被接受 %v", patch)
			}
		}
		after, err := db.Plans()
		if err != nil || !reflect.DeepEqual(before, after) {
			t.Fatal("拒绝调用不应改变任务", err)
		}
		legacy := p.Spec
		legacy.Rule = "cron:0 9 * * 1-5"
		oldID := uuid.NewString()
		if err = db.Save(oldID, 0, legacy, true, time.Now()); err != nil {
			t.Fatal(err)
		}
		if _, err = call("CronUpdate", map[string]any{"id": oldID, "revision": 1, "rule": "cron:*/15 9-17 * * 1-5"}); err != nil {
			t.Fatal(err)
		}
		if _, err = call("CronUpdate", map[string]any{"id": oldID, "revision": 2, "clock": "12:00"}); err == nil {
			t.Fatal("复杂规则不能单独填写开始时间")
		}
		if _, err = call("CronUpdate", map[string]any{"id": oldID, "revision": 2, "rule": "daily", "clock": "12:00"}); err != nil {
			t.Fatal(err)
		}
		got, err := db.Plan(oldID)
		if err != nil || got.Rule != "daily" || got.Clock != "12:00" {
			t.Fatal(got, err)
		}
	})
	t.Run("单次任务只接受每天和同日起止，拒绝时不写入", func(t *testing.T) {
		base := map[string]any{"prompt": "提醒", "zone": "Asia/Shanghai", "recurring": false, "rule": "daily", "clock": "09:00", "startDate": "2099-11-27", "endDate": "2099-11-27"}
		res, err := call("CronCreate", base)
		if err != nil {
			t.Fatal(err)
		}
		id := res.(map[string]any)["id"].(string)
		p, err := db.Plan(id)
		due := time.Date(2099, 11, 27, 1, 0, 0, 0, time.UTC)
		if err != nil || p.Rule != "daily" || p.StartDate != "2099-11-27" || p.EndDate != p.StartDate || p.Clock != "09:00" || p.Next != due.UnixMilli() || p.NextMillis(due) != 0 {
			t.Fatal(p, err)
		}
		before, err := db.Plans()
		if err != nil {
			t.Fatal(err)
		}
		for _, change := range []map[string]any{{"rule": "once"}, {"at": due.UnixMilli()}, {"rule": "interval:15m"}, {"startDate": nil}, {"endDate": ""}, {"endDate": "2099-11-28"}, {"clock": nil}, {"clock": "25:00"}, {"ongoing": true}, {"endClock": "10:00"}, {"expiresAt": 0}, {"rule": nil, "clock": nil, "cron": "0 9 * * *"}} {
			args := maps.Clone(base)
			for k, v := range change {
				if v == nil {
					delete(args, k)
				} else {
					args[k] = v
				}
			}
			if _, err := call("CronCreate", args); err == nil {
				t.Fatalf("错误创建被接受：%v", args)
			}
			args["id"], args["revision"] = id, 1
			delete(args, "zone")
			if _, err := call("CronUpdate", args); err == nil {
				t.Fatalf("错误修改被接受：%v", args)
			}
		}
		after, err := db.Plans()
		if err != nil || !reflect.DeepEqual(before, after) {
			t.Fatalf("拒绝后任务发生变化：%v", err)
		}
	})
}

func TestScheduledKnowledgeScopeMatch(t *testing.T) {
	const first = "aaaa0000-0000-4000-8000-000000000001"
	const second = "aaaa0000-0000-4000-8000-000000000002"
	const required = "aaaa0000-0000-4000-8000-000000000003"
	raw, err := json.Marshal([]store.PreferenceChange{{Kind: "knowledge_selection", IDs: []string{first, second}}})
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name   string
		user   []string
		actual []string
		want   bool
	}{
		{"同一范围允许不同顺序", []string{second, first}, []string{second, required, first}, true},
		{"缺少用户选库", []string{first, second}, []string{second, required}, false},
		{"缺少专家绑定", []string{first, second}, []string{second, first}, false},
		{"混入无关知识库", []string{first, second}, []string{second, required, first, uuid.NewString()}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := store.ResourcePreferences{KnowledgeBaseIDs: tc.actual, UserKnowledgeIDs: tc.user, RequiredKnowledgeIDs: []string{required}}
			if got := sameResources(&p, string(raw)); got != tc.want {
				t.Fatalf("匹配结果 %t，期望 %t", got, tc.want)
			}
		})
	}
}

func TestChatReceiptPreservesEffectiveLegacySelection(t *testing.T) {
	plan := schedule.Plan{Spec: schedule.Spec{Resources: `[{"kind":"knowledge_selection","ids":["aaaa0000-0000-4000-8000-000000000001"]},{"kind":"builtin_tool","name":"Grep","enabled":false},{"kind":"knowledge_selection"}]`}}
	choices := jobReceipt(plan)["resources"].([]store.PreferenceChange)
	if len(choices) != 2 || choices[0].Kind != "knowledge_selection" || !reflect.DeepEqual(choices[0].IDs, []string{}) || choices[1].Name != "Grep" {
		t.Fatal("旧任务的最后一次选库或工具设置未能还原", choices)
	}
}

func BenchmarkScheduledResourceMatch(b *testing.B) {
	prefs := store.ResourcePreferences{Enabled: map[string]bool{}}
	var choices []store.PreferenceChange
	enabled := true
	for i := range 4000 {
		id := fmt.Sprintf("skill/local/s%d", i)
		prefs.Enabled[id] = true
		if i < 150 {
			choices = append(choices, store.PreferenceChange{Kind: "resource", ID: id, Enabled: &enabled})
		}
	}
	raw, err := json.Marshal(choices)
	if err != nil {
		b.Fatal(err)
	}
	for b.Loop() {
		if !sameResources(&prefs, string(raw)) {
			b.Fatal("已生效的资源被判为不匹配")
		}
	}
}
