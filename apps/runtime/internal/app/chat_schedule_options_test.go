package app

import (
	"encoding/json"
	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/schedule"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
	"maps"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestChatPlanEditorParametersRoundTrip(t *testing.T) {
	bin, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	a, _ := operationAppWithEngine(t, scheduleChoiceCatalog{}, engine.Options{Bin: bin}, access.SessionRead)
	db, err := schedule.Open(t.TempDir(), "device")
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
		return a.chatSchedule(sid, "auto", "", tool, in)
	}
	res, err := call("CronCreate", map[string]any{"rule": "weekdays", "clock": "09:00", "zone": "Asia/Shanghai", "name": "工作日", "prompt": "整理附件", "new_chat": true, "model": "kimi", "effort": "high", "color": "#123456", "attachments": []map[string]string{{"name": "note.txt", "uri": "workspace:note.txt"}}})
	if err != nil {
		t.Fatal(err)
	}
	id := res.(map[string]any)["id"].(string)
	t.Run("多步正文在保存时逐行编号", func(t *testing.T) {
		steps := []string{"核对收件人。", "发送消息“早上好”。", "检查回执中的消息 ID。"}
		want := "1. 核对收件人。\n2. 发送消息“早上好”。\n3. 检查回执中的消息 ID。"
		for _, tool := range []string{"CronCreate", "ScheduleWakeup"} {
			args := map[string]any{"steps": steps, "delay_seconds": 60}
			if tool == "CronCreate" {
				args = map[string]any{"steps": steps, "zone": "UTC", "rule": "daily", "clock": "09:00"}
			}
			out, err := call(tool, args)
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
	for _, bad := range []map[string]any{{"effort": "medium"}, {"attachments": []map[string]string{{"name": "outside", "uri": "workspace:../outside"}}}, {"runMode": "bypassPermissions"}} {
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
