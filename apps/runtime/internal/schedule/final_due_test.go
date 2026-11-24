package schedule

import (
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestFinalDueDoesNotBlockScheduleReads(t *testing.T) {
	due := time.Date(2026, 11, 23, 9, 0, 0, 0, time.UTC)
	for _, delay := range []time.Duration{0, 48 * time.Hour} {
		t.Run(delay.String(), func(t *testing.T) {
			s, err := Open(t.TempDir(), "device")
			mustOK(t, err)
			defer s.Close()
			spec, id := testSpec(), uuid.NewString()
			spec.EndDate = due.Format(time.DateOnly)
			mustOK(t, s.Save(id, 0, spec, true, due.Add(-time.Hour)))
			now := due.Add(delay)
			registered := make(chan error, 1)
			go func() { registered <- s.Register(now) }()
			select {
			case err := <-registered:
				mustOK(t, err)
			case <-time.After(2 * time.Second):
				t.Fatal("最后一期到期登记未返回")
			}
			mustOK(t, s.Register(now))
			plans, err := s.Plans()
			mustOK(t, err)
			if len(plans) != 1 || plans[0].Next != 0 {
				t.Fatalf("最后一期后仍有下次安排：%+v", plans)
			}
			events, err := s.Calendar(due.UnixMilli(), now.AddDate(0, 0, 7).UnixMilli(), now)
			mustOK(t, err)
			want := "queued"
			if delay > 24*time.Hour {
				want = "missed"
			}
			if len(events) != 1 || events[0].RunID == "" || events[0].Due != due.UnixMilli() {
				t.Fatalf("最后一期丢失或重复：%+v", events)
			}
			r, err := s.RunByID(id, events[0].RunID)
			mustOK(t, err)
			if r.Status != want {
				t.Fatal(r)
			}
		})
	}
}

func TestExpiredPlanHasNoDueCursorAfterReopen(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir, "device")
	mustOK(t, err)
	now := time.Date(2026, 11, 23, 10, 0, 0, 0, time.UTC)
	spec, id := testSpec(), uuid.NewString()
	spec.EndDate = now.Format(time.DateOnly)
	mustOK(t, s.Save(id, 0, spec, false, now))
	_, err = s.db.Exec("UPDATE plans SET enabled=1,next=? WHERE id=?", time.Time{}.UnixMilli(), id)
	mustOK(t, err)
	mustOK(t, s.Close())
	s, err = Open(dir, "device")
	mustOK(t, err)
	defer s.Close()
	mustOK(t, s.Register(now))
	p, err := s.Plan(id)
	mustOK(t, err)
	runs, err := s.Runs(id)
	mustOK(t, err)
	if p.Next != 0 || len(runs) != 0 {
		t.Fatal("旧版无下次安排的计划不应触发运行", p.Next, runs)
	}
}
