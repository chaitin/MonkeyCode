package schedule

import (
	"database/sql"
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestIntervalSaveCalendarAndDispatch(t *testing.T) {
	db, e := Open(t.TempDir(), "local")
	mustOK(t, e)
	defer db.Close()
	spec := testSpec()
	spec.StartDate, spec.EndDate, spec.Clock, spec.Rule = "2026-11-23", "2026-11-24", "23:50", "interval:15m"
	first := time.Date(2026, 11, 23, 23, 50, 0, 0, time.UTC)
	before := first.Add(-time.Minute)
	id := uuid.NewString()
	mustOK(t, db.Save(id, 0, spec, true, before))
	plan, e := db.Plan(id)
	mustOK(t, e)
	if spec.NextMillis(before) != first.UnixMilli() || plan.Next != first.UnixMilli() {
		t.Fatal(plan)
	}
	events, e := db.Calendar(before.UnixMilli(), first.Add(46*time.Minute).UnixMilli(), before)
	mustOK(t, e)
	if len(events) != 4 {
		t.Fatal(events)
	}
	for i, event := range events {
		if event.Due != first.Add(time.Duration(i)*15*time.Minute).UnixMilli() {
			t.Fatal(event)
		}
	}
	now := first.Add(34 * time.Minute)
	mustOK(t, db.Register(now))
	mustOK(t, db.Register(now))
	r, e := db.Claim(t.Context(), now)
	mustOK(t, e)
	if r.Due != events[2].Due || r.Manual {
		t.Fatal(r)
	}
	rows, e := db.Runs(id)
	mustOK(t, e)
	if len(rows) != 2 || rows[1].MissedCount != 2 {
		t.Fatal(rows)
	}
	mustOK(t, db.Finish(r.ID, "completed", ""))
	// 跨查询边界的离线汇总没有为每个时刻生成记录，删掉汇总也必须保留中间排期。
	mustOK(t, db.RemoveRun(id, rows[1].ID))
	readSlots := func() []Occurrence {
		t.Helper()
		slots, err := db.Calendar(first.Add(time.Minute).UnixMilli(), first.Add(46*time.Minute).UnixMilli(), now)
		mustOK(t, err)
		return slots
	}
	slots := readSlots()
	if len(slots) != 3 || slots[0].Due != first.Add(15*time.Minute).UnixMilli() || slots[0].RunID != "" || slots[1].RunID != r.ID || slots[2].Due != first.Add(45*time.Minute).UnixMilli() {
		t.Fatal(slots)
	}
	spec.Rule = "interval:2h"
	mustOK(t, db.Save(id, 1, spec, true, now))
	plan, e = db.Plan(id)
	mustOK(t, e)
	if plan.Next != first.Add(2*time.Hour).UnixMilli() {
		t.Fatal(plan)
	}
	slots = readSlots()
	if len(slots) != 2 || slots[0].Due != first.Add(15*time.Minute).UnixMilli() || slots[1].RunID != r.ID {
		t.Fatal("改期只影响未来", slots)
	}
	mustOK(t, db.Remove(id, plan.Revision))
	slots, e = db.Calendar(first.UnixMilli(), first.Add(3*time.Hour).UnixMilli(), now)
	mustOK(t, e)
	if len(slots) != 0 {
		t.Fatal("已删除计划的过去与未来安排都不应显示", slots)
	}
	if _, err := db.RunByID(id, r.ID); !errors.Is(err, sql.ErrNoRows) {
		t.Fatal("已删除计划的旧记录不应再能打开", err)
	}
	if spec.NextMillis(first.Add(24*time.Hour)) != 0 {
		t.Fatal("有效期外仍有排期")
	}
}

func TestIntervalDSTAndValidation(t *testing.T) {
	spec := testSpec()
	spec.Zone, spec.StartDate, spec.Clock, spec.Rule = "America/New_York", "2026-11-01", "01:30", "interval:1h"
	first := time.Date(2026, 11, 1, 5, 30, 0, 0, time.UTC)
	if !spec.NextAfter(first.Add(-time.Minute)).Equal(first) || !spec.NextAfter(first).Equal(first.Add(time.Hour)) {
		t.Fatal("秋季回拨没有按实际小时排期")
	}
	spec.StartDate, spec.Clock = "2026-03-08", "02:30"
	spring := time.Date(2026, 3, 9, 6, 30, 0, 0, time.UTC)
	if !spec.NextAfter(spring.Add(-24 * time.Hour)).Equal(spring) {
		t.Fatal("使用了不存在的起始时刻")
	}
	for _, rule := range []string{"interval:0m", "interval:1.5h", "interval:10000m", "interval:001m", "interval:-1m", "interval:1s", "interval:"} {
		spec.Rule = rule
		if spec.Valid() {
			t.Fatalf("接受无效规则 %q", rule)
		}
	}
	spec.Rule = "interval:1m"
	spec.StartDate = ""
	if spec.Valid() {
		t.Fatal("间隔缺少固定起始日期")
	}
}
