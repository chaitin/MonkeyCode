package session

import (
	"testing"
	"time"
)

func TestReportingIssuesResumeAndCutover(t *testing.T) {
	s, _, owner, _ := sessionDBFixture(t)
	ctx := t.Context()
	at := time.Now().UTC()
	sid := turnSeedSession(t, s, owner, at)
	for i := 1; i <= 4; i++ {
		turnSeed(t, s, sid, i, at.Add(time.Duration(i)*time.Second))
	}
	turnCutover(t, s)
	turnExec(t, s, "SELECT reporting_seed_catalog($1)", owner)
	turnExec(t, s, "UPDATE reporting_backfill SET writers_ready=true")
	step := func(want int) {
		t.Helper()
		var got int
		if err := s.pool.QueryRow(ctx, "SELECT reporting_backfill_batch(1)").Scan(&got); err != nil || got != want {
			t.Fatalf("进度 %d 期望 %d: %v", got, want, err)
		}
	}
	check := func(query string) {
		t.Helper()
		var ok bool
		if err := s.pool.QueryRow(ctx, query).Scan(&ok); err != nil || !ok {
			t.Fatalf("断言失败: %s: %v", query, err)
		}
	}
	step(1)
	check("SELECT checked_turns=1 AND cursor_turn=1 AND NOT read_new FROM reporting_backfill")
	turnExec(t, s, "INSERT INTO session_turn_content(session_id,turn_index,input_text) VALUES($1,2,'保留已有值')", sid)
	turnExec(t, s, "INSERT INTO session_skill_events(session_id,turn_index,ordinal,skill_id,trigger,ok) VALUES($1,2,0,'未识别测试技能','model',false)", sid)
	turnExec(t, s, "INSERT INTO session_turn_resource_usage(session_id,turn_index,resource_type,reported_key,use_count,failed_count) VALUES($1,3,'skill','保留已有值',3,1)", sid)
	// 模拟未提交批次中断：异常、回填结果和游标必须一起回滚。
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = tx.Exec(ctx, "SELECT reporting_backfill_batch(1)"); err != nil {
		t.Fatal(err)
	}
	if err = tx.Rollback(ctx); err != nil {
		t.Fatal(err)
	}
	check("SELECT checked_turns=1 AND cursor_turn=1 AND NOT EXISTS(SELECT FROM reporting_backfill_issues) FROM reporting_backfill")
	step(1)
	check("SELECT checked_turns=2 AND cursor_turn=2 AND NOT paused FROM reporting_backfill")
	step(1)
	step(1)
	step(1)
	step(0)
	check("SELECT phase='complete' AND read_new AND checked_turns=4 FROM reporting_backfill")
	check("SELECT count(*)=3 AND count(*) FILTER(WHERE turn_index=2 AND reason IN ('skill_unmapped','content_conflict'))=2 AND count(*) FILTER(WHERE turn_index=3 AND reason='skill_conflict')=1 FROM reporting_backfill_issues")
	check("SELECT count(*)=4 AND bool_or(turn_index=2 AND input_text='保留已有值') AND bool_or(turn_index=4 AND input_text='monthly text') FROM session_turn_content")
	check("SELECT count(*)=2 AND sum(use_count)=4 FROM session_turn_resource_usage")
	step(0)
	check("SELECT checked_turns=4 AND (SELECT count(*)=3 FROM reporting_backfill_issues) FROM reporting_backfill")
}
