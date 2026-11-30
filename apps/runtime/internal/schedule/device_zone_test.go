package schedule

import (
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestTravelPreservesPendingRunAndChangesOnlyFutureCalendarTimes(t *testing.T) {
	// 周一晚上在上海已排好周二 09:00。设备切到东京后，这一期为 10:00。
	monday := time.Date(2026, 11, 23, 12, 0, 0, 0, time.UTC)
	tuesday := time.Date(2026, 11, 24, 1, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		name, rule           string
		chat, follow, oneDay bool
		second               time.Duration
	}{
		{"旧页面任务", "daily", false, false, false, 23 * time.Hour},
		{"默认聊天任务", "daily", true, true, false, 23 * time.Hour},
		{"明确指定或来源不明的旧聊天任务", "daily", true, false, false, 24 * time.Hour},
		{"固定间隔", "interval:24h", true, true, false, 24 * time.Hour},
		{"同日起止单次", "daily", true, true, true, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			zone := "Asia/Shanghai"
			dir := t.TempDir()
			currentZone := func() string { return zone }
			db, err := OpenWithDeviceZone(dir, "test", currentZone)
			mustOK(t, err)
			spec := testSpec()
			spec.Rule, spec.Zone, spec.Clock, spec.StartDate = tc.rule, zone, "09:00", "2026-11-24"
			if tc.oneDay {
				spec.EndDate = spec.StartDate
			}
			if tc.chat {
				spec.OriginSession = "chat"
			}
			if tc.follow && tc.rule == "daily" {
				spec.EndClock = "09:15"
			}
			spec.FollowDeviceZone = tc.follow
			id := uuid.NewString()
			mustOK(t, db.Save(id, 0, spec, true, monday))
			mustOK(t, db.Close())
			zone = "Asia/Tokyo"
			db, err = OpenWithDeviceZone(dir, "test", currentZone)
			mustOK(t, err)
			defer db.Close()
			p, err := db.Plan(id)
			mustOK(t, err)
			if p.Next != tuesday.UnixMilli() || ((!tc.chat || tc.follow) && p.DisplayZone != zone) {
				t.Fatal(p)
			}
			// 编辑标题和读取周历都不允许重排这一次。
			p.Name = "改名"
			mustOK(t, db.Save(id, p.Revision, p.Spec, true, monday))
			events, err := db.Calendar(monday.UnixMilli(), tuesday.Add(25*time.Hour).UnixMilli(), monday)
			mustOK(t, err)
			if len(events) == 0 || events[0].Due != tuesday.UnixMilli() {
				t.Fatal(events)
			}
			if tc.second == 0 && len(events) != 1 || tc.second > 0 && (len(events) != 2 || events[1].Due != tuesday.Add(tc.second).UnixMilli()) {
				t.Fatal(events)
			}
			mustOK(t, db.Register(tuesday.Add(-time.Minute)))
			runs, err := db.Runs(id)
			mustOK(t, err)
			if len(runs) != 0 {
				t.Fatal(runs)
			}
			mustOK(t, db.Register(tuesday))
			mustOK(t, db.Register(tuesday))
			runs, err = db.Runs(id)
			mustOK(t, err)
			if len(runs) != 1 || runs[0].Due != tuesday.UnixMilli() || runs[0].Status != "queued" {
				t.Fatal(runs)
			}
			p, err = db.Plan(id)
			mustOK(t, err)
			want := int64(0)
			if tc.second > 0 {
				want = tuesday.Add(tc.second).UnixMilli()
			}
			if p.Next != want {
				t.Fatalf("下期 = %d，期望 %d", p.Next, want)
			}
		})
	}
}
