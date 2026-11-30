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
	read(id, "starting")
	mustOK(t, s.BindMessage(id, "chat", "u-turn-1"))
	read(id, "running")
	mustOK(t, s.Finish(id, "completed", ""))
	read(id, "completed")
	mustOK(t, s.RemoveRun(plan, id))
	read("", "")
}

func TestCalendarExposesVerificationReasonOnlyForVisibleRun(t *testing.T) {
	s, err := Open(t.TempDir(), "calendar-review")
	mustOK(t, err)
	defer s.Close()
	now := time.Date(2026, 11, 23, 0, 0, 0, 0, time.UTC)
	plan, id := uuid.NewString(), uuid.NewString()
	mustOK(t, s.Save(plan, 0, testSpec(), true, now))
	p, err := s.Plan(plan)
	mustOK(t, err)
	_, err = s.db.Exec("INSERT INTO runs(id,plan,spec,due,status,detail,manual) SELECT ?,id,spec,?,'failed','schedule_verification_missing',0 FROM plans WHERE id=?", id, p.Next, plan)
	mustOK(t, err)
	check := func(status, reason string) {
		t.Helper()
		slots, err := s.Calendar(p.Next, p.Next+1, now)
		mustOK(t, err)
		if len(slots) != 1 || slots[0].RunStatus != status || slots[0].RunDetail != reason {
			t.Fatal(slots)
		}
	}
	check("failed", "schedule_verification_missing")
	mustOK(t, s.RemoveRun(plan, id))
	check("", "")
}
