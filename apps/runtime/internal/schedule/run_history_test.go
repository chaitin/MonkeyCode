package schedule

import (
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestHistoryLimitCountsExecutionsNotAttempts(t *testing.T) {
	s, err := Open(t.TempDir(), "owner")
	mustOK(t, err)
	defer s.Close()
	p, now := uuid.NewString(), time.Now()
	mustOK(t, s.Save(p, 0, testSpec(), true, now))
	add := func(status, detail string) string {
		now = now.Add(time.Second)
		id := uuid.NewString()
		mustOK(t, s.Manual(p, id, now))
		_, err := s.db.Exec("UPDATE runs SET status=?,detail=?,session='chat' WHERE id=?", status, detail, id)
		mustOK(t, err)
		return id
	}
	failed := add("failed", "upstream_rejected")
	for i := 0; i < 101; i++ {
		add("skipped", "session_busy")
	}
	add("queued", "")
	add("missed", "offline")
	add("cancelled", "")
	add("failed", "session_creation_failed")
	live := add("running", "")
	for _, scope := range []string{"", p} {
		rows, err := s.RecentRuns(scope, true)
		mustOK(t, err)
		if len(rows) != 1 || rows[0].ID != failed {
			t.Fatalf("history: %+v", rows)
		}
	}
	rows, err := s.Runs(p)
	mustOK(t, err)
	if !rows[0].NotStarted || !rows[1].NotStarted || rows[1].Detail != "session_creation_failed" {
		t.Fatal(rows[:2])
	}
	mustOK(t, s.BindMessage(live, "chat", "message"))
	rows, err = s.RecentRuns(p, true)
	mustOK(t, err)
	if len(rows) != 2 || rows[0].ID != live {
		t.Fatal(rows)
	}
	other, keep := uuid.NewString(), uuid.NewString()
	mustOK(t, s.Save(other, 0, testSpec(), true, now))
	mustOK(t, s.Manual(other, keep, now))
	mustOK(t, s.Remove(p, 1))
	rows, err = s.Runs("")
	mustOK(t, err)
	if len(rows) != 1 || rows[0].ID != keep {
		t.Fatal("全局列表应只剩另一个计划的记录", rows)
	}
	mustOK(t, s.Finish(live, "completed", ""))
	rows, err = s.RecentRuns("", true)
	mustOK(t, err)
	if len(rows) != 0 {
		t.Fatal("任务结束后不应重新出现在历史列表", rows)
	}
}
