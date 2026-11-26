package schedule

import (
	"context"
	"database/sql"
	"errors"
	"reflect"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestRemoveRunPreservesScheduleAndReceipts(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir, "owner")
	mustOK(t, err)
	defer func() { s.Close() }()
	now := time.Date(2026, 11, 23, 18, 25, 0, 0, time.UTC)
	p, key := uuid.NewString(), uuid.NewString()
	mustOK(t, s.Save(p, 0, testSpec(), true, now))
	before, err := s.Plan(p)
	mustOK(t, err)
	mustOK(t, s.Manual(p, key, now))
	if !errors.Is(s.RemoveRun(p, key), Conflict) {
		t.Fatal("removed queued run")
	}
	_, err = s.Claim(context.Background(), now)
	mustOK(t, err)
	if !errors.Is(s.RemoveRun(p, key), Conflict) {
		t.Fatal("removed running run")
	}
	mustOK(t, s.Bind(key, "chat"))
	mustOK(t, s.Finish(key, "completed", ""))
	other := uuid.NewString()
	mustOK(t, s.Manual(p, other, now.Add(5*time.Minute)))
	_, err = s.Claim(context.Background(), now)
	mustOK(t, err)
	mustOK(t, s.Finish(other, "unknown", ""))
	if !errors.Is(s.RemoveRun(p, other), Conflict) {
		t.Fatal("removed unreviewed run")
	}
	if !errors.Is(s.RemoveRun(uuid.NewString(), key), Conflict) {
		t.Fatal("accepted wrong plan")
	}
	mustOK(t, s.RemoveRun(p, key))
	mustOK(t, s.RemoveRun(p, key))
	mustOK(t, s.Close())
	s, err = Open(dir, "owner")
	mustOK(t, err)
	for _, scope := range []string{"", p} {
		rows, err := s.Runs(scope)
		mustOK(t, err)
		if len(rows) != 1 || rows[0].ID != other || rows[0].Removable {
			t.Fatal(rows)
		}
	}
	events, err := s.Calendar(now.UnixMilli(), now.Add(24*time.Hour).UnixMilli(), now)
	mustOK(t, err)
	if len(events) != 1 || events[0].Due != before.Next || events[0].RunID != "" {
		t.Fatal(events)
	}
	if _, err = s.RunByID(p, key); !errors.Is(err, sql.ErrNoRows) {
		t.Fatal(err)
	}
	after, err := s.Plan(p)
	mustOK(t, err)
	if !reflect.DeepEqual(before, after) {
		t.Fatal(after)
	}
	sid, err := s.LastSession(p)
	mustOK(t, err)
	if sid != "" { // 手动试跑的聊天不属于自动续聊链。
		t.Fatal(sid)
	}
	mustOK(t, s.Manual(p, key, now))
	receipt, err := s.RunReceipt(p, key)
	mustOK(t, err)
	if receipt.Status != "completed" {
		t.Fatal(receipt)
	}
	mustOK(t, s.Review(other))
	mustOK(t, s.Remove(p, before.Revision))
	mustOK(t, s.RemoveRun(p, other))
}

func TestRemovedScheduledRunKeepsSlotWithoutRedispatch(t *testing.T) {
	s, err := Open(t.TempDir(), "owner")
	mustOK(t, err)
	defer s.Close()
	now := time.Date(2026, 11, 23, 8, 0, 0, 0, time.UTC)
	p := uuid.NewString()
	spec := testSpec()
	mustOK(t, s.Save(p, 0, spec, true, now))
	due := spec.NextAfter(now)
	mustOK(t, s.Register(due))
	r, err := s.Claim(context.Background(), due)
	mustOK(t, err)
	mustOK(t, s.Finish(r.ID, "failed", ""))
	failed, err := s.RunByID(p, r.ID)
	mustOK(t, err)
	if !failed.Removable {
		t.Fatal("failed run cannot be removed")
	}
	mustOK(t, s.RemoveRun(p, r.ID))
	// 模拟系统时钟回拨后重新保存计划，原来的时刻只出现一次，也不会再次执行。
	mustOK(t, s.Save(p, 1, spec, true, now))
	events, err := s.Calendar(now.UnixMilli(), due.Add(25*time.Hour).UnixMilli(), now)
	mustOK(t, err)
	if len(events) != 2 || events[0].Due != due.UnixMilli() || events[0].RunID != "" || events[1].Due != spec.NextAfter(due).UnixMilli() {
		t.Fatal(events)
	}
	mustOK(t, s.Register(due))
	if _, err = s.Claim(context.Background(), due); !errors.Is(err, sql.ErrNoRows) {
		t.Fatal("duplicate dispatch", err)
	}
}
