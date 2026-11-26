package app

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/schedule"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
)

func TestScheduleRunNowDispatchReceipt(t *testing.T) {
	a, _, _ := operationApp(t)
	const server = "https://fixture.invalid"
	a.identity = identity.New(identity.Options{ServerURL: server, ProfileDir: a.opts.ProfileDir, UserID: "fixture", Ephemeral: true, Log: func(string) {}})
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	check(a.identity.Adopt(&identity.Credentials{Server: server, UserID: "fixture", Tokens: &identity.TokenSet{AccessToken: "fixture"}}))
	db, err := schedule.Open(t.TempDir(), "fixture")
	check(err)
	a.schedules = db
	slots := make(chan struct{}, 1)
	slots <- struct{}{}
	a.startScheduleDispatcher(time.Hour, slots) // 禁止用下一次定时扫描碰巧通过测试。
	a.registerSchedules()
	wire := newRemoteTestTransport()
	conn := a.Connect(t.Context(), wire, true)
	defer conn.Close()
	plan, key := uuid.NewString(), uuid.NewString()
	spec := schedule.Spec{Name: "立即启动", Prompt: "test", Project: "missing", Rule: "daily", Zone: "UTC", Clock: "09:00", Effort: "default", Notice: "none"}
	check(db.Save(plan, 0, spec, false, time.Now()))
	submit := func() schedule.Run {
		t.Helper()
		msg := wire.call(t, "_monkeyai/schedules/run", map[string]any{"id": plan, "requestId": key})
		if msg.Error != nil {
			t.Fatal(msg.Error)
		}
		var r schedule.Run
		check(json.Unmarshal(msg.Result, &r))
		if r.ID != key || r.Plan != plan || !r.Manual {
			t.Fatalf("回执不是刚提交的一轮: %+v", r)
		}
		return r
	}
	if r := submit(); r.Status != "queued" || r.Started != 0 {
		t.Fatal(r)
	}
	<-slots
	if r := submit(); r.Started == 0 || (r.Status != "running" && r.Status != "failed") {
		t.Fatalf("有空位时不应等轮询: %+v", r)
	}
	rows, err := db.Runs(plan)
	check(err)
	if len(rows) != 1 {
		t.Fatalf("确认回执创建了 %d 轮", len(rows))
	}
}

func TestScheduleReservedSessionIsNotAChatLink(t *testing.T) {
	a, _, _ := operationApp(t)
	r := schedule.Run{Status: "running", Session: uuid.NewString()}
	if err := a.projectScheduleRun(&r); err != nil || r.Session != "" || r.Status != "running" {
		t.Fatal(r, err)
	}
	sid := uuid.NewString()
	if _, err := a.store.Create(&store.SessionInfo{ID: sid, Cwd: t.TempDir(), Mode: "auto", Status: "created"}); err != nil {
		t.Fatal(err)
	}
	r.Session = sid
	if err := a.projectScheduleRun(&r); err != nil || r.Session != sid {
		t.Fatal(r, err)
	}
}
