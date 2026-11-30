package schedule

import (
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestSidebarLatestExecution(t *testing.T) {
	s, err := Open(t.TempDir(), "sidebar")
	mustOK(t, err)
	defer s.Close()
	plan := uuid.NewString()
	mustOK(t, s.Save(plan, 0, testSpec(), true, time.Now()))
	insert := func(chat, origin string, due, started int) string {
		t.Helper()
		id := uuid.NewString()
		_, err := s.db.Exec("INSERT INTO runs(id,plan,spec,due,started,status,session,manual) SELECT ?,id,json_set(spec,'$.originSession',?),?,?,'completed',?,1 FROM plans WHERE id=?", id, origin, due, started, chat, plan)
		mustOK(t, err)
		return id
	}
	insert("old", "", 300, 10)
	first := insert("new", "", 100, 20)
	last := insert("new", "", 200, 30)
	insert("source", "source", 400, 40)
	available := map[string]bool{"old": true, "new": true, "source": true}
	check := func(want string) {
		t.Helper()
		plans, err := s.SessionPlans(available)
		mustOK(t, err)
		if len(plans) != 2 || plans["new"] != (SessionPlan{ID: plan, Run: want, Latest: true}) || plans["old"].Latest {
			t.Fatalf("unexpected session entries: %+v", plans)
		}
	}
	check(last)
	// 先绑定编号、后创建会话。失败的执行仍有记录，但不能抢走最近会话入口。
	failed := insert("not-created", "", 500, 50)
	_, err = s.db.Exec("UPDATE runs SET status='failed',detail='session_creation_failed' WHERE id=?", failed)
	mustOK(t, err)
	check(last)
	mustOK(t, s.RemoveRun(plan, last))
	check(first)
	// 执行失败不同于创建失败：已建成的会话仍应能打开查看错误。
	withChat := insert("old", "", 600, 60)
	_, err = s.db.Exec("UPDATE runs SET status='failed',detail='engine_reported_failure' WHERE id=?", withChat)
	mustOK(t, err)
	plans, err := s.SessionPlans(available)
	mustOK(t, err)
	if plans["old"] != (SessionPlan{ID: plan, Run: withChat, Latest: true}) || plans["new"].Latest {
		t.Fatalf("expected failed run with an existing chat to remain accessible: %+v", plans)
	}
}
