package schedule

import (
	"database/sql"
	"errors"
	"github.com/google/uuid"
	"testing"
	"time"
)

func TestChatReminderReopenRescheduleAndCancel(t *testing.T) {
	dir := t.TempDir()
	db, err := Open(dir, "owner")
	mustOK(t, err)
	now := time.Date(2026, 11, 23, 8, 0, 0, 0, time.UTC)
	id := uuid.NewString()
	spec := testSpec()
	spec.OriginSession = uuid.NewString()
	spec.RunMode = "auto"
	spec.NewChat = false
	spec.Rule = "once"
	spec.At = now.Add(time.Hour).UnixMilli()
	mustOK(t, db.Save(id, 0, spec, true, now))
	spec.At += 3600000
	mustOK(t, db.Save(id, 1, spec, true, now))
	mustOK(t, db.Close())
	db, err = Open(dir, "owner")
	mustOK(t, err)
	p, err := db.Plan(id)
	mustOK(t, err)
	if p.Next != spec.At || p.Revision != 2 || p.OriginSession != spec.OriginSession {
		t.Fatal(p)
	}
	mustOK(t, db.Register(now.Add(time.Hour)))
	if _, err = db.Claim(t.Context(), now.Add(time.Hour)); !errors.Is(err, sql.ErrNoRows) {
		t.Fatal(err)
	}
	due := time.UnixMilli(spec.At)
	mustOK(t, db.Register(due))
	r, err := db.Claim(t.Context(), due)
	mustOK(t, err)
	mustOK(t, db.Bind(r.ID, spec.OriginSession))
	queued, err := db.RetryBusyChat(r.ID, due)
	mustOK(t, err)
	if !queued {
		t.Fatal("忙碌的原会话未重新排队")
	}
	if _, err = db.Claim(t.Context(), due); !errors.Is(err, sql.ErrNoRows) {
		t.Fatal(err)
	}
	mustOK(t, db.Remove(id, 2))
	mustOK(t, db.Close())
	db, err = Open(dir, "owner")
	mustOK(t, err)
	defer db.Close()
	mustOK(t, db.Register(due.Add(time.Minute)))
	if _, err = db.Claim(t.Context(), due.Add(time.Minute)); !errors.Is(err, sql.ErrNoRows) {
		t.Fatal("取消后重启又被领取", err)
	}
}

func TestChatCronCalendarAndExpiry(t *testing.T) {
	s := testSpec()
	s.Rule = "cron:*/15 9-10 * * 1-5"
	s.Zone = "Asia/Shanghai"
	loc, _ := time.LoadLocation(s.Zone)
	now := time.Date(2026, 11, 23, 9, 0, 0, 0, loc)
	s.ExpiresAt = now.Add(20 * time.Minute).UnixMilli()
	if !s.Valid() || s.NextMillis(now) != now.Add(15*time.Minute).UnixMilli() || s.NextMillis(now.Add(15*time.Minute)) != 0 {
		t.Fatal("重复规则或到期边界错误")
	}
}
