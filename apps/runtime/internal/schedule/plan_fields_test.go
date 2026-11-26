package schedule

import (
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestPlanStartDateAndColor(t *testing.T) {
	s, err := Open(t.TempDir(), "plan-fields")
	mustOK(t, err)
	defer s.Close()
	spec := testSpec()
	spec.Zone, spec.Rule, spec.Clock = "Asia/Shanghai", "weekdays", "00:15"
	spec.StartDate, spec.Color = "2027-05-01", "mint" // 星期六，且远于普通的两周搜索窗口。
	now := time.Date(2026, 11, 23, 12, 0, 0, 0, time.UTC)
	want := time.Date(2027, 5, 2, 16, 15, 0, 0, time.UTC)
	id := uuid.NewString()
	mustOK(t, s.Save(id, 0, spec, true, now))
	p, err := s.Plan(id)
	mustOK(t, err)
	if p.StartDate != spec.StartDate || p.Color != "mint" || p.Next != want.UnixMilli() || !spec.NextAfter(now).Equal(want) {
		t.Fatalf("start date or color mismatch: %+v", p)
	}
	slots, err := s.Calendar(want.AddDate(0, 0, -7).UnixMilli(), want.UnixMilli(), now)
	mustOK(t, err)
	if len(slots) != 0 {
		t.Fatal("occurrence before start date", slots)
	}
	spec.StartDate, spec.EndDate = "2027-05-01", "2027-05-04"
	if got := spec.NextAfter(now); !got.Equal(want) {
		t.Fatal("end date excluded the last weekday", got)
	}
	if got := spec.NextAfter(want); got.IsZero() || got.In(time.FixedZone("CST", 8*3600)).Format(time.DateOnly) > spec.EndDate {
		t.Fatal("end date excluded its own weekday", got)
	}
	if !spec.NextAfter(want.AddDate(0, 0, 2)).IsZero() {
		t.Fatal("occurrence after end date")
	}
	spec.EndDate = "2027-04-30"
	if spec.Valid() {
		t.Fatal("end date before start date accepted")
	}
	spec.EndDate = ""
	spec.StartDate = "2027-02-29"
	if spec.Valid() {
		t.Fatal("nonexistent civil date accepted")
	}
	spec.StartDate = ""
	spec.Color = "unrecognized"
	if spec.Valid() {
		t.Fatal("unrecognized color accepted")
	}
	spec.Color = ""
	if !spec.Valid() {
		t.Fatal("existing plans require no date or color")
	}
}
