package app

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/schedule"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
)

func TestScheduleRecoveryUnlocksOnlyFinishedTurn(t *testing.T) {
	a, _, _ := operationApp(t)
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	dir := t.TempDir()
	db, err := schedule.Open(dir, "fixture")
	check(err)
	a.schedules = db
	now := time.Date(2026, 11, 30, 15, 59, 0, 0, time.UTC)
	plan, runID := uuid.NewString(), uuid.NewString()
	check(db.Save(plan, 0, schedule.Spec{Name: "查行情", Prompt: "查行情", Rule: "daily", Clock: "16:00", Zone: "UTC", Effort: "default", Notice: "none"}, true, now))
	check(db.Manual(plan, runID, now))
	_, err = db.Claim(t.Context(), now)
	check(err)
	const sid = "session"
	_, err = a.store.Create(&store.SessionInfo{ID: sid, Cwd: dir, Mode: "auto", Status: "created"})
	check(err)
	_, err = a.store.Record(sid, store.EventInput{Direction: "out", Message: []byte(`{"jsonrpc":"2.0","id":1,"method":"session/sendMessage","params":{"session_id":"session","message":"查行情"}}`)})
	check(err)
	check(db.Bind(runID, sid))
	check(db.BindMessage(runID, sid, a.store.UserMessage(sid).ID))
	check(db.Close())
	db, err = schedule.Open(dir, "fixture")
	check(err)
	defer db.Close()
	a.schedules = db
	a.reconcileScheduleTurns("")
	if err := db.Manual(plan, uuid.NewString(), now); !errors.Is(err, schedule.ReviewRequired) {
		t.Fatalf("仍在执行时丢失防重: %v", err)
	}
	nextDue := func() time.Time { t.Helper(); p, e := db.Plan(plan); check(e); return time.UnixMilli(p.Next) }
	firstDue := nextDue()
	check(db.RegisterWithResults(firstDue, a.reconcileScheduleTurns, nil))
	rows, err := db.Runs(plan)
	check(err)
	if len(rows) != 2 || rows[1].Status != "skipped" || rows[1].Due != firstDue.UnixMilli() {
		t.Fatalf("仍在执行不应启动下一轮: %+v", rows)
	}
	secondDue := nextDue()
	// 模拟刚做过后台核对，随后才收到停止；到期决策不能等待下一次全局扫描。
	a.reconcileScheduleTurns("")
	_, err = a.store.SetState(sid, store.StatePatch{"status": "interrupted"}, true)
	check(err)
	check(db.RegisterWithResults(secondDue, a.reconcileScheduleTurns, nil))
	check(db.RegisterWithResults(secondDue, a.reconcileScheduleTurns, nil))
	r, err := db.RunReceipt(plan, runID)
	check(err)
	if r.Status != "interrupted" || r.Detail != "" || !r.Removable {
		t.Fatal(r)
	}
	rows, err = db.Runs(plan)
	check(err)
	if len(rows) != 3 || rows[0].Status != "queued" || rows[0].Due != secondDue.UnixMilli() || rows[0].ID == runID {
		t.Fatalf("只应入队本次新排期: %+v", rows)
	}
	check(db.Manual(plan, uuid.NewString(), now))
}

func TestScheduleRunsIsolatesBrokenTurnHistory(t *testing.T) {
	a, auth, _ := operationAppWithScopes(t, false, access.SessionRead, access.SessionControl, access.FilesRead)
	adoptScheduleIdentity(t, a)
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	db, err := schedule.Open(t.TempDir(), "fixture")
	check(err)
	defer db.Close()
	a.schedules = db
	a.registerSchedules()
	a.registerSessionReads()
	now := time.Now()
	plan, good, bad, sid := uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString()
	check(db.Save(plan, 0, schedule.Spec{Name: "检查", Prompt: "检查", Rule: "daily", Zone: "UTC", Clock: "16:00", Effort: "default", Notice: "none"}, false, now))
	start := func(id string) {
		t.Helper()
		check(db.Manual(plan, id, now))
		_, err := db.Claim(t.Context(), now)
		check(err)
	}
	start(good)
	check(db.Finish(good, "completed", ""))
	start(bad)
	_, err = a.store.Create(&store.SessionInfo{ID: sid, Cwd: t.TempDir(), Mode: "auto", Status: "created"})
	check(err)
	_, err = a.store.Record(sid, store.EventInput{Direction: "out", Message: []byte(`{"jsonrpc":"2.0","id":1,"method":"session/sendMessage","params":{"message":"检查"}}`)})
	check(err)
	check(db.Bind(bad, sid))
	check(db.BindMessage(bad, sid, a.store.UserMessage(sid).ID))
	_, err = a.store.SetState(sid, store.StatePatch{"status": "interrupted"}, true)
	check(err)
	check(os.WriteFile(filepath.Join(a.opts.ProfileDir, "runtime", "sessions", sid, "replay.jsonl"), []byte("!"), 0600))
	for _, status := range []string{"running", "unknown"} {
		if status == "unknown" {
			check(db.Finish(bad, status, "turn_unconfirmed"))
			a.reconcileScheduleTurns(plan)
		}
		var rows []schedule.Run
		check(json.Unmarshal(readCloudSchedule(t, a, auth, "runs", map[string]any{"id": plan, "run": bad, "historyOnly": true}), &rows))
		if len(rows) != 2 {
			t.Fatal(rows)
		}
		for _, r := range rows {
			switch r.ID {
			case bad:
				if !r.SessionStatusUnavailable || r.SessionStatus != "" || r.Status != status {
					t.Fatal(r)
				}
			case good:
				if r.SessionStatusUnavailable || r.Status != "completed" {
					t.Fatal(r)
				}
			default:
				t.Fatal(r)
			}
		}
	}
	if err := db.Manual(plan, uuid.NewString(), now); !errors.Is(err, schedule.ReviewRequired) {
		t.Fatalf("读取损坏的历史不得解除防重: %v", err)
	}
}
