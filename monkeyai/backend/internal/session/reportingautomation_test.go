package session

import (
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/session/sqlc"
	"testing"
	"time"
)

func TestUnattendedReporting(t *testing.T) {
	for _, standalone := range []bool{false, true} {
		name := "分角色"
		if standalone {
			name = "单进程"
		}
		t.Run(name, func(t *testing.T) {
			s, _, user, _ := sessionDBFixture(t)
			ctx := t.Context()
			q := sqlc.New(s.pool)
			at := time.Now().UTC()
			sid := turnSeedSession(t, s, user, at)
			turnSeed(t, s, sid, 1, at)
			step := func(want int32) {
				t.Helper()
				n, err := q.BackfillReportingFacts(ctx, sqlc.BackfillReportingFactsParams{InitialAdmin: "not-configured@example.invalid", Standalone: standalone})
				if err != nil || n != want {
					t.Fatalf("维护返回 %d，期望 %d: %v", n, want, err)
				}
			}
			check := func(condition string) {
				t.Helper()
				var ok bool
				if err := s.pool.QueryRow(ctx, "SELECT "+condition+" FROM reporting_backfill").Scan(&ok); err != nil || !ok {
					t.Fatalf("状态不符: %s: %v", condition, err)
				}
			}
			lease := func(role string) {
				t.Helper()
				if err := q.RenewReportingLease(ctx, role); err != nil {
					t.Fatal(err)
				}
			}
			if standalone {
				lease("standalone")
			} else {
				lease("control")
				step(0)
				check("NOT writers_ready")
				lease("proxy")
			}
			step(0)
			check("NOT read_new")
			turnCutover(t, s)
			step(0)
			check("NOT catalog_ready")
			turnExec(t, s, "UPDATE users SET role='admin' WHERE id=$1", user)
			if !standalone {
				turnExec(t, s, "UPDATE reporting_writer_leases SET expires_at=now() WHERE plane='proxy'")
				step(0)
				check("NOT catalog_ready")
				lease("proxy")
			}
			turnExec(t, s, `CREATE FUNCTION fail_projection() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION USING ERRCODE='40001'; END $$;
CREATE TRIGGER test_projection_failure BEFORE INSERT ON session_turn_content FOR EACH ROW EXECUTE FUNCTION fail_projection()`)
			step(-1)
			check("failures=1 AND retry_at>now() AND error_code IS NOT NULL AND NOT paused AND NOT read_new AND checked_turns=0")
			step(0)
			// 解除测试故障，推进数据库中的重试时钟，不等待真实退避时间。
			turnExec(t, s, "DROP TRIGGER test_projection_failure ON session_turn_content")
			turnExec(t, s, "UPDATE reporting_backfill SET retry_at=now()-interval '1 second'")
			step(1)
			check("checked_turns=1 AND failures=0 AND retry_at IS NULL AND NOT read_new")
			turnExec(t, s, "UPDATE reporting_backfill SET paused=true")
			step(0)
			check("paused AND NOT read_new")
			turnExec(t, s, "UPDATE reporting_backfill SET paused=false")
			step(0)
			check("phase='complete' AND read_new")
			turnExec(t, s, "UPDATE reporting_backfill SET read_new=false")
			step(0)
			check("NOT read_new")
		})
	}
}
func TestReportingEmptyCutover(t *testing.T) {
	s, _, user, _ := sessionDBFixture(t)
	turnCutover(t, s)
	turnExec(t, s, "UPDATE users SET role='admin' WHERE id=$1", user)
	q := sqlc.New(s.pool)
	if err := q.RenewReportingLease(t.Context(), "standalone"); err != nil {
		t.Fatal(err)
	}
	if _, err := q.BackfillReportingFacts(t.Context(), sqlc.BackfillReportingFactsParams{Standalone: true}); err != nil {
		t.Fatal(err)
	}
	var done bool
	if err := s.pool.QueryRow(t.Context(), "SELECT phase='complete' AND read_new AND NOT paused AND error_code IS NULL FROM reporting_backfill").Scan(&done); err != nil || !done {
		t.Fatalf("升级后未自动恢复：%v", err)
	}
}
