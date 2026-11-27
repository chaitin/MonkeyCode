// [INPUT]: 使用设备时钟、持久化运行状态和日历规则。
// [OUTPUT]: 验证离线补跑窗口及超出历史上限的待核查记录。
// [POS]: 计划库恢复边界回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package schedule

import (
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestRecoveryClaimsLatestAtDayBoundary(t *testing.T) {
	for _, tc := range []struct {
		name, rule string
		elapsed    time.Duration
		latest     bool
	}{
		{"before", "daily", 24*time.Hour - time.Millisecond, false},
		{"exact", "daily", 24 * time.Hour, true},
		{"after", "daily", 24*time.Hour + time.Millisecond, true},
		{"weekly still eligible at 24h", "1", 24 * time.Hour, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			s, e := Open(dir, "device")
			mustOK(t, e)
			first := time.Date(2026, 11, 2, 9, 0, 0, 0, time.UTC)
			spec := testSpec()
			spec.Rule = tc.rule
			id := uuid.NewString()
			mustOK(t, s.Save(id, 0, spec, true, first.Add(-time.Hour)))
			mustOK(t, s.Register(first))
			mustOK(t, s.Close())
			s, e = Open(dir, "device")
			mustOK(t, e)
			defer s.Close()
			now := first.Add(tc.elapsed)
			mustOK(t, s.Register(now))
			mustOK(t, s.Register(now))
			r, e := s.Claim(t.Context(), now)
			mustOK(t, e)
			want := first
			if tc.latest {
				want = first.AddDate(0, 0, 1)
			}
			if r.Due != want.UnixMilli() {
				t.Fatalf("claimed %s, want %s", time.UnixMilli(r.Due), want)
			}
			rows, e := s.Runs(id)
			mustOK(t, e)
			if tc.latest && (len(rows) != 2 || rows[1].Status != "missed") {
				t.Fatal(rows)
			}
		})
	}
}

func TestUnreviewedRunRemainsAccessibleOutsideHistory(t *testing.T) {
	s, e := Open(t.TempDir(), "device")
	mustOK(t, e)
	defer s.Close()
	start := time.Date(2026, 11, 1, 8, 0, 0, 0, time.UTC)
	id, key := uuid.NewString(), uuid.NewString()
	mustOK(t, s.Save(id, 0, testSpec(), true, start))
	mustOK(t, s.Manual(id, key, start))
	_, e = s.Claim(t.Context(), start)
	mustOK(t, e)
	mustOK(t, s.Finish(key, "unknown", "turn_unconfirmed"))
	for i := 0; i < 105; i++ {
		mustOK(t, s.Register(start.AddDate(0, 0, i).Add(time.Hour)))
	}
	for _, filter := range []string{"", id} {
		rows, e := s.Runs(filter)
		mustOK(t, e)
		if len(rows) != 101 || rows[0].ID != key || rows[0].Status != "unknown" {
			t.Fatal("unexpected history order", len(rows))
		}
	}
	if err := s.Manual(id, uuid.NewString(), start); err != ReviewRequired {
		t.Fatal(err)
	}
	old, e := s.RunByID(id, key)
	mustOK(t, e)
	if old.Status != "unknown" {
		t.Fatal(old)
	}
	mustOK(t, s.Review(key))
	rows, e := s.Runs(id)
	mustOK(t, e)
	if len(rows) != 100 || rows[0].Status != "skipped" {
		t.Fatal("resolved run still pinned")
	}
	mustOK(t, s.Manual(id, uuid.NewString(), start))
}

func TestOfflineSummaryCountsOnlyScheduledOccurrences(t *testing.T) {
	for _, tc := range []struct {
		name, rule, zone, first, end, back string
		missed                             int
		catchUp                            bool
	}{
		{"weekdays", "weekdays", "Asia/Shanghai", "2026-11-20 09:00", "", "2026-11-25 10:00", 3, true},
		{"expired", "weekdays", "Asia/Shanghai", "2026-11-20 09:00", "2026-11-24", "2026-11-26 10:00", 3, false},
		{"dst-gap", "daily", "America/New_York", "2026-03-07 02:30", "", "2026-03-10 03:00", 2, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, err := Open(t.TempDir(), "device")
			mustOK(t, err)
			defer s.Close()
			loc, err := time.LoadLocation(tc.zone)
			mustOK(t, err)
			parse := func(v string) time.Time {
				d, err := time.ParseInLocation("2006-01-02 15:04", v, loc)
				mustOK(t, err)
				return d
			}
			first, back := parse(tc.first), parse(tc.back)
			p, id := testSpec(), uuid.NewString()
			p.StartDate, p.EndDate, p.Clock, p.Zone, p.Rule = first.Format(time.DateOnly), tc.end, first.Format("15:04"), tc.zone, tc.rule
			mustOK(t, s.Save(id, 0, p, true, first.Add(-time.Hour)))
			mustOK(t, s.Register(back))
			mustOK(t, s.Register(back))
			rows, err := s.Runs(id)
			mustOK(t, err)
			want := 1
			if tc.catchUp {
				want++
			}
			if len(rows) != want {
				t.Fatal(rows)
			}
			miss := rows[len(rows)-1]
			if miss.Status != "missed" || miss.MissedCount != tc.missed || miss.Due != first.UnixMilli() || miss.Detail != "offline" {
				t.Fatal(miss)
			}
			if tc.catchUp && (rows[0].Status != "queued" || rows[0].MissedCount != 0) {
				t.Fatal(rows[0])
			}
		})
	}
}
