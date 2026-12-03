package session

import (
	"os"
	"testing"
	"time"
)

func TestReportingUpgradeAcrossPartitionPhases(t *testing.T) {
	for _, phase := range []string{"backfill", "partitioned", "observation_done"} {
		t.Run(phase, func(t *testing.T) {
			s, _, user, _ := sessionDBFixture(t)
			migrate := func(dir string) {
				t.Helper()
				b, err := os.ReadFile("../../migrations/000069_session_reporting." + dir + ".sql")
				if err != nil {
					t.Fatal(err)
				}
				turnExec(t, s, string(b))
			}
			migrate("down")
			oldTime := time.Now().UTC()
			id := turnSeedSession(t, s, user, oldTime)
			turnSeed(t, s, id, 1, oldTime)
			if phase != "backfill" {
				turnCutover(t, s)
			}
			if phase == "observation_done" {
				turnExec(t, s, "SELECT session_finish_turn_observation()")
			}
			migrate("up")
			turnExec(t, s, "SELECT reporting_seed_catalog($1)", user)
			turnExec(t, s, "SELECT reporting_seed_catalog($1)", user)
			var n int
			if err := s.pool.QueryRow(t.Context(), "SELECT count(*) FROM reporting_skill_keys k JOIN expert_skills x ON x.skill_id=k.skill_id JOIN skills s ON s.id=k.skill_id WHERE x.expert_id='00000000-0000-8000-8000-000000000001' AND s.origin='builtin' AND NOT s.enabled").Scan(&n); err != nil || n != 34 {
				t.Fatalf("技能目录 %d: %v", n, err)
			}
			turnSeed(t, s, id, 2, oldTime.Add(time.Second))
			turnExec(t, s, "UPDATE session_turns SET expert_known=true,snapshot_covered_types=ARRAY['skill'] WHERE session_id=$1 AND turn_index=2", id)
			turnExec(t, s, "INSERT INTO session_turn_content(session_id,turn_index,input_text) VALUES($1,2,'合成测试')", id)
			const usage = "INSERT INTO session_turn_resource_usage(session_id,turn_index,resource_type,use_count,failed_count) VALUES($1,2,'skill',1,1)"
			turnExec(t, s, usage, id)
			if _, err := s.pool.Exec(t.Context(), usage, id); err == nil {
				t.Fatal("无键失败分组重复")
			}
			if phase == "backfill" {
				turnCutover(t, s)
			}
			turnInvariant(t, s, phase != "observation_done")
			turnExec(t, s, "DELETE FROM session_turns WHERE session_id=$1 AND turn_index=2", id)
			if phase == "observation_done" {
				turnExec(t, s, "DELETE FROM session_turns WHERE session_id=$1", id)
				turnExec(t, s, "SELECT reporting_purge_legacy(ARRAY[$1::uuid])", id)
				if err := s.pool.QueryRow(t.Context(), "SELECT count(*) FROM session_turns_legacy WHERE session_id=$1", id).Scan(&n); err != nil || n != 0 {
					t.Fatal("旧镜像残留", n, err)
				}
			}
			if err := s.pool.QueryRow(t.Context(), "SELECT (SELECT count(*) FROM session_turn_content)+(SELECT count(*) FROM session_turn_resource_usage)").Scan(&n); err != nil || n != 0 {
				t.Fatalf("清除后残留 %d: %v", n, err)
			}
		})
	}
}

func TestReportingBackfillResume(t *testing.T) {
	s, _, user, _ := sessionDBFixture(t)
	at := time.Now().UTC()
	sid := turnSeedSession(t, s, user, at)
	turnSeed(t, s, sid, 1, at)
	turnSeed(t, s, sid, 2, at)
	turnExec(t, s, "INSERT INTO session_skill_events(session_id,turn_index,ordinal,skill_id,trigger,ok) VALUES($1,1,0,'skill:expert:monkeyai-design:craft-color','model',true),($1,1,1,NULL,'model',false)", sid)
	turnCutover(t, s)
	step := func(want int) {
		t.Helper()
		var n int
		if err := s.pool.QueryRow(t.Context(), "SELECT reporting_backfill_batch(1)").Scan(&n); err != nil || n != want {
			t.Fatalf("回填进度=%d,期望%d: %v", n, want, err)
		}
	}
	step(0)
	turnExec(t, s, "SELECT reporting_seed_catalog($1)", user)
	step(0)
	turnExec(t, s, "UPDATE reporting_backfill SET writers_ready=true")
	step(1)
	turnExec(t, s, "UPDATE reporting_backfill SET paused=true")
	step(0)
	var readNew bool
	if err := s.pool.QueryRow(t.Context(), "SELECT read_new FROM reporting_backfill").Scan(&readNew); err != nil || readNew {
		t.Fatalf("未完成回填时不得切读: %v", err)
	}
	turnExec(t, s, "UPDATE reporting_backfill SET paused=false")
	step(1)
	step(1)
	step(0)
	var ok bool
	if err := s.pool.QueryRow(t.Context(), "SELECT (SELECT phase='complete' AND checked_turns=2 AND read_new FROM reporting_backfill) AND (SELECT count(*)=2 FROM session_turn_content) AND (SELECT sum(use_count)=2 AND sum(failed_count)=1 AND count(resource_id)=1 FROM session_turn_resource_usage)").Scan(&ok); err != nil || !ok {
		t.Fatalf("回填对账失败: %v", err)
	}
	turnExec(t, s, "UPDATE reporting_backfill SET read_new=false")
	step(0)
	if err := s.pool.QueryRow(t.Context(), "SELECT read_new FROM reporting_backfill").Scan(&readNew); err != nil || readNew {
		t.Fatalf("人工回退后不得再次自动切读: %v", err)
	}
}
