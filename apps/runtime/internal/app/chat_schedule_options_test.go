package app

import (
	"encoding/json"
	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/schedule"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
	"os"
	"path/filepath"
	"testing"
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
	res, err := call("CronCreate", map[string]any{"rule": "weekdays", "clock": "09:00", "zone": "Asia/Shanghai", "name": "工作日", "prompt": "整理附件", "new_chat": true, "enabled": true, "model": "kimi", "effort": "high", "color": "#123456", "notice": "important", "attachments": []map[string]string{{"name": "note.txt", "uri": "workspace:note.txt"}}})
	if err != nil {
		t.Fatal(err)
	}
	id := res.(map[string]any)["id"].(string)
	p, err := db.Plan(id)
	if err != nil || p.Rule != "weekdays" || p.Clock != "09:00" || p.Color != "#123456" || len(p.Attachments) != 1 || p.OriginSession != sid || p.Model != "kimi" || p.Notice != "important" || p.ExpiresAt != 0 {
		t.Fatal(p, err)
	}
	_, err = call("CronUpdate", map[string]any{"id": id, "revision": 1, "name": "改名", "color": "", "notice": "none"})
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
	_, err = call("CronUpdate", map[string]any{"id": id, "revision": 2, "rule": "interval:15m", "startDate": "2026-01-01", "endDate": "2099-12-31", "clock": "10:00", "attachments": []any{}, "enabled": false})
	if err != nil {
		t.Fatal(err)
	}
	p2, err = db.Plan(id)
	if err != nil || p2.Rule != "interval:15m" || p2.EndDate != "2099-12-31" || p2.Enabled || len(p2.Attachments) != 0 || p2.NewChat != true {
		t.Fatal(p2, err)
	}
	args := map[string]any{"cron": "0 9 * * 1-5", "recurring": true, "zone": "Asia/Shanghai", "prompt": "起床"}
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
	if err != nil || p.Rule != "cron:30 10 * * 1-5" || p.ExpiresAt != 0 || p.NewChat {
		t.Fatal(p, err)
	}
}
