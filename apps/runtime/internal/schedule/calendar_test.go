package schedule

import (
	"database/sql"
	"errors"
	"github.com/google/uuid"
	"testing"
	"time"
)

func TestWeekCalendarUsesRealDatesAndDoesNotDispatch(t *testing.T) {
	s, err := Open(t.TempDir(), "calendar")
	mustOK(t, err)
	defer s.Close()
	spec := testSpec()
	spec.Zone = "America/New_York"
	spec.Clock = "02:30"
	id := uuid.NewString()
	monday := time.Date(2026, 3, 2, 5, 0, 0, 0, time.UTC)
	end := monday.Add(167 * time.Hour)
	mustOK(t, s.Save(id, 0, spec, true, monday))
	items, err := s.Calendar(monday.UnixMilli(), end.UnixMilli(), monday)
	mustOK(t, err)
	if len(items) != 6 {
		t.Fatalf("DST gap: got %d occurrences", len(items))
	}
	for _, item := range items {
		if item.RunID != "" || item.Plan != id || time.UnixMilli(item.Due).UTC().Hour() != 7 {
			t.Fatal(item)
		}
	}
	runs, err := s.Runs(id)
	mustOK(t, err)
	if len(runs) != 0 {
		t.Fatal("viewing week submitted a run")
	}
	p, err := s.Plan(id)
	mustOK(t, err)
	mustOK(t, s.Save(id, p.Revision, spec, false, monday))
	items, err = s.Calendar(monday.UnixMilli(), end.UnixMilli(), monday)
	mustOK(t, err)
	if len(items) != 0 {
		t.Fatal("paused plan has projected runs")
	}
}
func TestCalendarKeepsExactHistoricalRunAndAnchor(t *testing.T) {
	s, e := Open(t.TempDir(), "history")
	mustOK(t, e)
	defer s.Close()
	p := uuid.NewString()
	start := time.Date(2026, 11, 2, 0, 0, 0, 0, time.UTC).UnixMilli()
	mustOK(t, s.Save(p, 0, testSpec(), false, time.UnixMilli(start)))
	first := ""
	for i := 0; i < 105; i++ {
		id := uuid.NewString()
		if i == 0 {
			first = id
		}
		_, e = s.db.Exec("INSERT INTO runs(id,plan,spec,due,status,session,manual) SELECT ?,id,spec,?,'completed','shared',0 FROM plans WHERE id=?", id, start+int64(i)*60000, p)
		mustOK(t, e)
	}
	short, e := s.Runs(p)
	mustOK(t, e)
	if len(short) != 100 {
		t.Fatal(len(short))
	}
	all, e := s.Calendar(start, start+105*60000, time.Now())
	mustOK(t, e)
	if len(all) != 105 || all[0].RunID != first {
		t.Fatal("week lost its first run")
	}
	if _, e = s.RunByID("other", first); !errors.Is(e, sql.ErrNoRows) {
		t.Fatal(e)
	}
	mustOK(t, s.BindMessage(first, "other", "wrong"))
	mustOK(t, s.BindMessage(first, "shared", "u-original"))
	mustOK(t, s.BindMessage(first, "shared", "u-followup"))
	anchor, e := s.MessageAnchor(first)
	mustOK(t, e)
	if anchor != "u-original" {
		t.Fatal(anchor)
	}
}

func TestDailyPlanAfterNineStartsTomorrowAndRepeats(t *testing.T) {
	s, err := Open(t.TempDir(), "calendar")
	mustOK(t, err)
	defer s.Close()
	spec, id := testSpec(), uuid.NewString()
	spec.Zone, spec.StartDate = "Asia/Shanghai", "2026-11-23"
	loc, err := time.LoadLocation(spec.Zone)
	mustOK(t, err)
	now := time.Date(2026, 11, 23, 10, 0, 0, 0, loc)
	due := time.Date(2026, 11, 24, 9, 0, 0, 0, loc)
	mustOK(t, s.Save(id, 0, spec, true, now))
	p, err := s.Plan(id)
	mustOK(t, err)
	events, err := s.Calendar(now.Add(-2*time.Hour).UnixMilli(), due.AddDate(0, 0, 2).UnixMilli(), now)
	mustOK(t, err)
	if p.Next != due.UnixMilli() || len(events) != 2 || events[0].Due != p.Next || events[1].Due != due.AddDate(0, 0, 1).UnixMilli() {
		t.Fatal("周历应从明天九点开始", p, events)
	}
	for i := 0; i < 2; i++ {
		at := due.AddDate(0, 0, i)
		mustOK(t, s.Register(at))
		r, err := s.Claim(t.Context(), at)
		mustOK(t, err)
		if r.Manual || r.Due != at.UnixMilli() || r.Plan != id {
			t.Fatal("未按周历安排自动领取", r)
		}
		mustOK(t, s.Finish(r.ID, "completed", ""))
	}
}

func TestExpiredPlanCannotBeEnabledButSavedPlanKeepsItsCalendarSlot(t *testing.T) {
	s, err := Open(t.TempDir(), "calendar")
	mustOK(t, err)
	defer s.Close()
	spec := testSpec()
	spec.Zone = "Asia/Shanghai"
	spec.Clock = "00:30"
	spec.StartDate = "2026-11-23"
	spec.EndDate = spec.StartDate
	at := time.Date(2026, 11, 22, 16, 30, 0, 0, time.UTC)
	now := at.Add(time.Hour)
	id := uuid.NewString()
	if err := s.Save(id, 0, spec, true, now); !errors.Is(err, NoFutureRun) {
		t.Fatal("不应创建已过期的计划", err)
	}
	if _, err := s.Plan(id); !errors.Is(err, sql.ErrNoRows) {
		t.Fatal("失败的创建留下了计划", err)
	}
	mustOK(t, s.Save(id, 0, spec, false, now))
	if err := s.Save(id, 1, spec, true, now); !errors.Is(err, NoFutureRun) {
		t.Fatal("不应重新启用已过期的计划", err)
	}
	mustOK(t, s.Register(now))
	p, err := s.Plan(id)
	mustOK(t, err)
	if p.Enabled || p.Next != 0 || p.Revision != 1 {
		t.Fatal(p)
	}
	// 模拟旧版本已保存但没有下次安排的数据。
	_, err = s.db.Exec("UPDATE plans SET enabled=1 WHERE id=?", id)
	mustOK(t, err)
	read := func(start, end int64) []Occurrence {
		t.Helper()
		items, err := s.Calendar(start, end, now)
		mustOK(t, err)
		return items
	}
	events := read(at.UnixMilli(), now.UnixMilli())
	if len(events) != 1 || events[0].RunID != "" || events[0].Plan != id || events[0].Due != at.UnixMilli() {
		t.Fatal(events)
	}
	if items := read(now.UnixMilli(), now.AddDate(0, 0, 7).UnixMilli()); len(items) != 0 {
		t.Fatal(items)
	}
	runs, err := s.Runs(id)
	mustOK(t, err)
	if len(runs) != 0 {
		t.Fatal(runs)
	}
	key := uuid.NewString()
	_, err = s.db.Exec("INSERT INTO runs(id,plan,spec,due,status,manual) SELECT ?,id,spec,?,'completed',0 FROM plans WHERE id=?", key, at.UnixMilli(), id)
	mustOK(t, err)
	events = read(at.UnixMilli(), now.UnixMilli())
	if len(events) != 1 || events[0].RunID != key {
		t.Fatal(events)
	}
	mustOK(t, s.RemoveRun(id, key))
	if items := read(at.UnixMilli(), now.UnixMilli()); len(items) != 1 || items[0].Due != at.UnixMilli() || items[0].RunID != "" {
		t.Fatal(items)
	}
}
