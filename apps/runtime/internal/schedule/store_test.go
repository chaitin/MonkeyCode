// [INPUT]: 使用临时 SQLite 计划库和执行设备时钟。
// [OUTPUT]: 验证领取互斥、回执幂等和设备重启后的人工核查。
// [POS]: 计划库的持久状态回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package schedule

import (
	"context"
	"database/sql"
	"errors"
	"github.com/google/uuid"
	"sync"
	"testing"
	"time"
)

func testSpec() Spec {
	return Spec{Name: "周报", Prompt: "整理进展", Rule: "daily", Zone: "UTC", Clock: "09:00", Notice: "none", Effort: "default", NewChat: true}
}
func mustOK(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}
func TestClaimRecoveryAndIdentity(t *testing.T) {
	dir := t.TempDir()
	s, e := Open(dir, "account/device")
	mustOK(t, e)
	id, key := uuid.NewString(), uuid.NewString()
	now := time.Now()
	mustOK(t, s.Save(id, 0, testSpec(), false, now))
	mustOK(t, s.Manual(id, key, now))
	mustOK(t, s.Manual(id, key, now))
	second := uuid.NewString()
	mustOK(t, s.Manual(id, second, now))
	var wg sync.WaitGroup
	out := make(chan Run, 8)
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			r, e := s.Claim(context.Background(), now)
			if e == nil {
				out <- r
			} else if !errors.Is(e, sql.ErrNoRows) {
				t.Error(e)
			}
		}()
	}
	wg.Wait()
	if len(out) != 1 {
		t.Fatal(len(out))
	}
	mustOK(t, s.Bind(key, "previous"))
	mustOK(t, s.Close())
	if wrong, e := Open(dir, "other"); e == nil {
		wrong.Close()
		t.Fatal("owner mismatch accepted")
	}
	s, e = Open(dir, "account/device")
	mustOK(t, e)
	defer s.Close()
	runs, e := s.Runs(id)
	mustOK(t, e)
	if len(runs) != 2 || runs[0].Session != "previous" || runs[0].Status != "unknown" {
		t.Fatal(runs)
	}
	if _, e = s.Claim(t.Context(), now); !errors.Is(e, sql.ErrNoRows) {
		t.Fatal("重启前排队的手动轮次绕过核查", e)
	}
	mustOK(t, s.Manual(id, second, now))
	if e := s.Manual(id, uuid.NewString(), now); !errors.Is(e, ReviewRequired) {
		t.Fatal(e)
	}
	mustOK(t, s.Review(key))
	mustOK(t, s.Review(key))
	r, e := s.Claim(context.Background(), now)
	mustOK(t, e)
	if r.ID != second {
		t.Fatal(r)
	}
	if _, e = s.Claim(context.Background(), now); !errors.Is(e, sql.ErrNoRows) {
		t.Fatal(e)
	}
	mustOK(t, s.Manual(id, uuid.NewString(), now))
}
func TestOfflineEditAndPause(t *testing.T) {
	s, e := Open(t.TempDir(), "owner")
	mustOK(t, e)
	defer s.Close()
	spec := testSpec()
	id := uuid.NewString()
	now := time.Date(2026, 11, 1, 8, 0, 0, 0, time.UTC)
	mustOK(t, s.Save(id, 0, spec, true, now))
	later := now.Add(5*24*time.Hour + time.Hour)
	mustOK(t, s.Register(later))
	mustOK(t, s.Register(later))
	rows, e := s.Runs(id)
	mustOK(t, e)
	if len(rows) != 2 || rows[0].Status != "queued" || rows[0].Due != later.UnixMilli() || rows[1].Status != "missed" {
		t.Fatal(rows)
	}
	mustOK(t, s.Save(id, 1, spec, false, later))
	if !errors.Is(s.Remove(id, 1), Conflict) {
		t.Fatal("stale revision")
	}
	if _, e := s.Claim(context.Background(), later); !errors.Is(e, sql.ErrNoRows) {
		t.Fatal(e)
	}
	mustOK(t, s.Manual(id, uuid.NewString(), later))
	mustOK(t, s.Remove(id, 2))
	p, e := s.Plans()
	mustOK(t, e)
	if len(p) != 0 {
		t.Fatal(p)
	}
	rows, e = s.Runs(id)
	mustOK(t, e)
	if len(rows) != 0 {
		t.Fatal(rows)
	}
}
func TestDST(t *testing.T) {
	s := testSpec()
	s.Zone = "America/New_York"
	s.Clock = "02:30"
	v := s.NextAfter(time.Date(2026, 3, 8, 5, 0, 0, 0, time.UTC))
	if v.Day() != 9 || v.Hour() != 2 {
		t.Fatal(v)
	}
	s.Clock = "01:30"
	v = s.NextAfter(time.Date(2026, 11, 1, 4, 0, 0, 0, time.UTC))
	if v.UTC().Hour() != 5 || s.NextAfter(v).Day() != 2 {
		t.Fatal(v)
	}
}
