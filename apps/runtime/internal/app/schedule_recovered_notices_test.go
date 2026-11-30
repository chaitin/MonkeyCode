package app

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/schedule"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
)

func TestScheduleRecoveredNoticesWaitForPage(t *testing.T) {
	a, _, _ := operationApp(t)
	adoptScheduleIdentity(t, a)
	dir := t.TempDir()
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	open := func() { t.Helper(); db, err := schedule.Open(dir, "fixture"); check(err); a.schedules = db }
	open()
	defer func() { a.schedules.Close() }()
	a.registerSchedules()
	now := time.Date(2026, 12, 1, 8, 0, 0, 0, time.UTC)
	due := now.Add(time.Minute)
	want := map[string]schedule.RecoveredNotice{}
	receipts := map[string]schedule.Run{}
	for _, c := range []struct{ name, rule, notice string }{
		{"所有提醒", "adaptive", "all"}, {"仅重要", "adaptive", "important"},
		{"静默", "adaptive", "none"}, {"一次性", "once", "all"},
	} {
		sid, plan := uuid.NewString(), uuid.NewString()
		spec := schedule.Spec{Name: c.name, Prompt: "检查进度", Rule: c.rule, At: due.UnixMilli(), Clock: "00:00", Zone: "UTC", OriginSession: sid, Effort: "default", Notice: c.notice}
		check(a.schedules.Save(plan, 0, spec, true, now))
		check(a.schedules.RegisterWithResults(due, nil, nil))
		run, err := a.schedules.Claim(t.Context(), due)
		check(err)
		if run.Plan != plan {
			t.Fatal(run)
		}
		_, err = a.store.Create(&store.SessionInfo{ID: sid, Cwd: dir, Mode: "auto", Status: "created"})
		check(err)
		_, err = a.store.Record(sid, store.EventInput{Direction: "out", Message: []byte(`{"jsonrpc":"2.0","id":1,"method":"session/sendMessage","params":{"message":"检查进度"}}`)})
		check(err)
		check(a.schedules.Bind(run.ID, sid))
		check(a.schedules.BindMessage(run.ID, sid, a.store.UserMessage(sid).ID))
		_, err = a.store.Record(sid, store.EventInput{Direction: "in", Message: []byte(`{"jsonrpc":"2.0","method":"turn/stopped","params":{"stop_reason":"end_turn"}}`)})
		check(err)
		receipts[plan] = run
		if c.rule == "adaptive" && c.notice != "none" {
			want[run.ID] = schedule.RecoveredNotice{ID: run.ID, Plan: plan, Name: c.name, Session: sid, Status: "failed", Detail: "adaptive_decision_missing"}
		}
	}

	// 会话已经结束，但进程尚未写入计划结果；整个恢复阶段没有工作台连接。
	check(a.schedules.Close())
	open()
	a.reconcileScheduleTurns("")
	a.reconcileScheduleTurns("")
	for plan, before := range receipts {
		p, err := a.schedules.Plan(plan)
		check(err)
		if !p.Enabled || p.Next != 0 || p.At != due.UnixMilli() {
			t.Fatal(p)
		}
		runs, err := a.schedules.Runs(plan)
		check(err)
		if len(runs) != 1 || runs[0].ID != before.ID {
			t.Fatalf("恢复不应补跑: %+v", runs)
		}
		if p.Rule == "adaptive" && (runs[0].Status != "failed" || runs[0].Detail != "adaptive_decision_missing") || p.Rule == "once" && runs[0].Status != "completed" {
			t.Fatal(runs[0])
		}
	}
	check(a.schedules.Close())
	open()
	const method = "_monkeyai/schedules/takeRecoveredNotices"
	other := newRemoteTestTransport()
	nonPage := a.Connect(t.Context(), other, false)
	defer nonPage.Close()
	if m := other.call(t, method, map[string]any{}); m.Error == nil {
		t.Fatal("非页面连接不应消费提醒")
	}
	for i := 0; i < 2; i++ {
		wire := newRemoteTestTransport()
		page := a.Connect(t.Context(), wire, true)
		defer page.Close()
		reply, _ := fileProjectionRPC(t, wire, method, map[string]any{})
		var batch struct {
			Items []schedule.RecoveredNotice
			More  bool
		}
		check(json.Unmarshal(reply.Result, &batch))
		if batch.More || len(batch.Items) != len(want) {
			t.Fatalf("第 %d 次领取：%+v，剩余预期 %+v", i+1, batch, want)
		}
		for _, n := range batch.Items {
			if expected, ok := want[n.ID]; !ok || n != expected {
				t.Fatal(n)
			}
			delete(want, n.ID)
		}
		a.reconcileScheduleTurns("")
	}
}
