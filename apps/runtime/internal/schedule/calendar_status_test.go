package schedule

import (
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestCalendarShowsOnlyVisibleScheduledRunState(t *testing.T) {
	s, err := Open(t.TempDir(), "calendar-status")
	mustOK(t, err)
	defer s.Close()
	start := time.Date(2026, 11, 23, 0, 0, 0, 0, time.UTC)
	plan, id := uuid.NewString(), uuid.NewString()
	mustOK(t, s.Save(plan, 0, testSpec(), true, start))
	p, err := s.Plan(plan)
	mustOK(t, err)
	read := func(wantID, wantStatus string) {
		t.Helper()
		slots, err := s.Calendar(p.Next, p.Next+1, time.UnixMilli(p.Next))
		mustOK(t, err)
		if len(slots) != 1 || slots[0].RunID != wantID || slots[0].RunStatus != wantStatus {
			t.Fatalf("want %q %q, got %+v", wantID, wantStatus, slots)
		}
	}
	_, err = s.db.Exec("INSERT INTO runs(id,plan,spec,due,status,manual) SELECT ?,id,spec,?,'completed',1 FROM plans WHERE id=?", uuid.NewString(), p.Next, plan)
	mustOK(t, err)
	read("", "")
	_, err = s.db.Exec("INSERT INTO runs(id,plan,spec,due,status,manual) SELECT ?,id,spec,?,'running',0 FROM plans WHERE id=?", id, p.Next, plan)
	mustOK(t, err)
	read(id, "starting")
	_, err = s.db.Exec("UPDATE runs SET session='chat' WHERE id=?", id)
	mustOK(t, err)
	read(id, "running")
	mustOK(t, s.Finish(id, "completed", ""))
	read(id, "completed")
	mustOK(t, s.RemoveRun(plan, id))
	read("", "")
}
