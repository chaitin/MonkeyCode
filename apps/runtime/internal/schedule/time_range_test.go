package schedule

import (
	"database/sql"
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestDailyTimeWindowUsesPlanZoneAndBothEndpoints(t *testing.T) {
	db, err := Open(t.TempDir(), "local")
	mustOK(t, err)
	defer db.Close()
	s := testSpec()
	s.StartDate, s.EndDate, s.Rule, s.Clock, s.EndClock, s.Zone = "2026-11-24", "2026-11-25", "interval:30m", "09:00", "10:00", "Asia/Shanghai"
	first := time.Date(2026, 11, 24, 1, 0, 0, 0, time.UTC)
	id := uuid.NewString()
	mustOK(t, db.Save(id, 0, s, true, first.Add(-time.Minute)))
	slots, err := db.Calendar(first.UnixMilli(), first.Add(48*time.Hour).UnixMilli(), first.Add(-time.Minute))
	mustOK(t, err)
	if len(slots) != 6 {
		t.Fatal(slots)
	}
	for i, delta := range []int{0, 30, 60, 1440, 1470, 1500} {
		if slots[i].Due != first.Add(time.Duration(delta)*time.Minute).UnixMilli() {
			t.Fatal(slots[i])
		}
	}
	// 即使错过最后一次排期，时段外恢复也不能补跑。
	now := first.Add(25*time.Hour + time.Minute)
	mustOK(t, db.Register(now))
	_, err = db.Claim(t.Context(), now)
	if !errors.Is(err, sql.ErrNoRows) {
		t.Fatal(err)
	}
	runs, err := db.Runs(id)
	mustOK(t, err)
	if len(runs) != 1 || runs[0].MissedCount != 6 {
		t.Fatal(runs)
	}
	s.EndClock = "08:59"
	if s.Valid() {
		t.Fatal("接受了倒置的有效时间")
	}
}
