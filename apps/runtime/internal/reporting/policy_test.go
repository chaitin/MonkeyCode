/**
 * [INPUT]: 依赖持久上报状态、首次策略与重启夹具。
 * [OUTPUT]: 验证旧会话在首次策略返回前保存新轮次；关闭决定在写盘失败后仍不可反转，清理前持久保存，保留旧积压。
 * [POS]: 约束冷启动与策略确认边界，防止静默漏报或跨策略上传。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package reporting

import (
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
)

func TestPolicyDiscardSurvivesDecisionWriteFailure(t *testing.T) {
	for _, cleanupBlocked := range []bool{false, true} {
		t.Run(fmt.Sprintf("cleanup_blocked=%t", cleanupBlocked), func(t *testing.T) {
			var calls atomic.Int64
			received := make(chan []Turn, 1)
			s, info := fixture(t, func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				if r.Method == http.MethodPut {
					fmt.Fprint(w, `{"state_seq":1,"acked_turn":0}`)
					return
				}
				reader, err := gzip.NewReader(r.Body)
				if err != nil {
					t.Error(err)
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				defer reader.Close()
				var body struct {
					Turns []Turn `json:"turns"`
				}
				if err := json.NewDecoder(reader).Decode(&body); err != nil || len(body.Turns) != 2 {
					t.Errorf("invalid recovered reports: %+v, %v", body, err)
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				received <- body.Turns
				fmt.Fprintf(w, `{"acked_turn":%d}`, body.Turns[1].Index)
			})
			start(t, s, info)
			appendEvent(t, s, "session/sendMessage", map[string]any{"message": "previous backlog"}, "out", 1)
			finished(t, s)
			restarted, err := New(s.opts)
			if err != nil {
				t.Fatal(err)
			}
			defer restarted.Stop()
			stat, err := os.Stat(restarted.eventPath(sessionID, restarted.states[sessionID]))
			if err != nil {
				t.Fatal(err)
			}
			if err := restarted.Begin(Begin{Info: info, Seq: 1, Offset: stat.Size()}); err != nil {
				t.Fatal(err)
			}
			appendEvent(t, restarted, "session/sendMessage", map[string]any{"message": "must discard"}, "out", 2)
			finished(t, restarted)
			path := filepath.Join(restarted.folder(sessionID), "state.json")
			if err := os.Rename(path, path+".backup"); err != nil {
				t.Fatal(err)
			}
			if err := os.Mkdir(path, 0700); err != nil {
				t.Fatal(err)
			}
			restarted.applyPolicy(false, "")
			if pending := restarted.states[sessionID].PolicyPending; pending == nil || !pending.Discard {
				t.Fatal("failed write forgot the decision to discard provisional turns")
			}
			// 下一次已开启，但磁盘仍不可写；不能反转决定或提前删除封存文件。
			restarted.applyPolicy(true, "")
			restarted.syncSession(context.Background(), sessionID)
			if calls.Load() != 0 || restarted.Status().Error != "local_write_failed" {
				t.Fatal("reenabling bypassed the unsaved discard decision")
			}
			sealed := restarted.sealedPath(sessionID, 2)
			if _, err := os.Stat(sealed); err != nil {
				t.Fatalf("cleanup ran before its decision was durable: %v", err)
			}
			if err := os.Remove(path); err != nil {
				t.Fatal(err)
			}
			if err := os.Rename(path+".backup", path); err != nil {
				t.Fatal(err)
			}
			if cleanupBlocked {
				if err := os.Remove(sealed); err != nil {
					t.Fatal(err)
				}
				if err := os.Mkdir(sealed, 0700); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(filepath.Join(sealed, "block"), nil, 0600); err != nil {
					t.Fatal(err)
				}
				restarted.applyPolicy(true, "")
				var persisted diskState
				if err := readJSON(path, &persisted); err != nil || persisted.PolicyPending == nil || !persisted.PolicyPending.Discard {
					t.Fatalf("retry did not persist the decision before cleanup: %+v, %v", persisted.PolicyPending, err)
				}
				restarted = reopen(t, restarted)
				if err := os.RemoveAll(sealed); err != nil {
					t.Fatal(err)
				}
			}
			restarted.applyPolicy(true, "")
			if st := restarted.states[sessionID]; st.PolicyPending != nil || st.NextTurn != 2 || st.BuiltThrough != 1 {
				t.Fatalf("reenabling retained the discarded turn: %+v", st)
			}
			stat, err = os.Stat(restarted.eventPath(sessionID, restarted.states[sessionID]))
			if err != nil {
				t.Fatal(err)
			}
			if err := restarted.Begin(Begin{Info: info, Seq: 2, Offset: stat.Size()}); err != nil {
				t.Fatal(err)
			}
			appendEvent(t, restarted, "session/sendMessage", map[string]any{"message": "after reenable"}, "out", 3)
			finished(t, restarted)
			restarted.syncSession(context.Background(), sessionID)
			select {
			case turns := <-received:
				if turns[0].Index != 1 || turns[0].Input.Text != "previous backlog" || turns[1].Index != 2 || turns[1].Input.Text != "after reenable" {
					t.Fatalf("discarded data entered the upload queue: %+v", turns)
				}
			default:
				t.Fatalf("recovered reports were not uploaded: %+v", restarted.Status())
			}
		})
	}
}

func TestExistingSessionCapturesBeforeFirstPolicy(t *testing.T) {
	for _, enabled := range []bool{true, false} {
		name := "disabled"
		if enabled {
			name = "enabled"
		}
		t.Run(name, func(t *testing.T) {
			s, info := fixture(t, nil)
			start(t, s, info)
			appendEvent(t, s, "session/sendMessage", map[string]any{"message": "previous backlog"}, "out", 1)
			finished(t, s)
			previous, err := os.ReadFile(s.reportPath(sessionID, 1))
			if err != nil {
				t.Fatal(err)
			}
			restarted, err := New(s.opts)
			if err != nil {
				t.Fatal(err)
			}
			defer restarted.Stop()
			seq := int64(1)
			for _, message := range []string{"first after restart", "second before policy"} {
				if !restarted.Capturing(sessionID) {
					t.Fatal("enrolled session silently skips inputs before the first policy")
				}
				stat, err := os.Stat(restarted.eventPath(sessionID, restarted.states[sessionID]))
				if err != nil {
					t.Fatal(err)
				}
				if err := restarted.Begin(Begin{Info: info, Seq: seq, Offset: stat.Size()}); err != nil {
					t.Fatal(err)
				}
				seq++
				appendEvent(t, restarted, "session/sendMessage", map[string]any{"message": message}, "out", seq)
				if err := restarted.Finish(sessionID, &engine.TurnStopped{StopReason: "complete"}); err != nil {
					t.Fatal(err)
				}
			}
			if err := restarted.buildThrough(context.Background(), sessionID); err != nil {
				t.Fatal(err)
			}
			if restarted.states[sessionID].BuiltThrough != 1 {
				t.Fatal("unconfirmed policy allowed reports to be built")
			}
			// 策略返回前再重启一次，暂存边界不能只存在内存。
			recovered, err := New(s.opts)
			if err != nil {
				t.Fatal(err)
			}
			defer recovered.Stop()
			recovered.applyPolicy(enabled, "")
			if err := recovered.buildThrough(context.Background(), sessionID); err != nil {
				t.Fatal(err)
			}
			after, err := os.ReadFile(recovered.reportPath(sessionID, 1))
			if err != nil || string(after) != string(previous) {
				t.Fatal("policy resolution changed previously approved backlog")
			}
			if enabled {
				if recovered.states[sessionID].BuiltThrough != 3 || report(t, recovered, 2).Input.Text != "first after restart" || report(t, recovered, 3).Input.Text != "second before policy" {
					t.Fatal("enabled policy lost the provisional turns")
				}
			} else {
				if st := recovered.states[sessionID]; st.NextTurn != 2 || st.BuiltThrough != 1 || st.Pending != nil {
					t.Fatalf("disabled policy retained provisional turns: %+v", st)
				}
				for _, index := range []int64{2, 3} {
					if _, err := os.Stat(recovered.sealedPath(sessionID, index)); !os.IsNotExist(err) {
						t.Fatal("disabled provisional context was not removed")
					}
				}
				recovered.applyPolicy(true, "")
				stat, _ := os.Stat(recovered.eventPath(sessionID, recovered.states[sessionID]))
				if err := recovered.Begin(Begin{Info: info, Seq: seq, Offset: stat.Size()}); err != nil {
					t.Fatal(err)
				}
				appendEvent(t, recovered, "session/sendMessage", map[string]any{"message": "after reenable"}, "out", seq+1)
				finished(t, recovered)
				if report(t, recovered, 2).Input.Text != "after reenable" {
					t.Fatal("reenabling reused discarded turn data")
				}
			}
		})
	}
}

func TestPolicyConfirmationWriteFailurePreventsUpload(t *testing.T) {
	var calls atomic.Int64
	s, info := fixture(t, func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.Method == http.MethodPut {
			fmt.Fprint(w, `{"state_seq":1,"acked_turn":0}`)
		} else {
			fmt.Fprint(w, `{"acked_turn":1}`)
		}
	})
	restarted, err := New(s.opts)
	if err != nil {
		t.Fatal(err)
	}
	defer restarted.Stop()
	start(t, restarted, info)
	if err := restarted.Finish(sessionID, &engine.TurnStopped{StopReason: "complete"}); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(restarted.folder(sessionID), "state.json")
	if err := os.Rename(path, path+".backup"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(path, 0700); err != nil {
		t.Fatal(err)
	}
	restarted.applyPolicy(true, "")
	restarted.syncSession(context.Background(), sessionID)
	if calls.Load() != 0 || restarted.states[sessionID].PolicyPending == nil || restarted.Status().Error != "local_write_failed" {
		t.Fatal("failed policy confirmation was treated as permission to upload")
	}
	if time.Until(restarted.nextPolicy) > retryInitial {
		t.Fatal("policy write failure waits a full policy interval before retrying")
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(path+".backup", path); err != nil {
		t.Fatal(err)
	}
	restarted.applyPolicy(true, "")
	if err := restarted.buildThrough(context.Background(), sessionID); err != nil {
		t.Fatal(err)
	}
	restarted.syncSession(context.Background(), sessionID)
	if calls.Load() != 2 || restarted.states[sessionID].AckedTurn != 1 || restarted.Status().Error != "" {
		t.Fatalf("repaired policy state did not resume upload: %+v", restarted.Status())
	}
}

func TestPolicyDiscardSurvivesCleanupFailureAndRestart(t *testing.T) {
	s, info := fixture(t, nil)
	start(t, s, info)
	finished(t, s)
	restarted, err := New(s.opts)
	if err != nil {
		t.Fatal(err)
	}
	defer restarted.Stop()
	start(t, restarted, info)
	appendEvent(t, restarted, "session/sendMessage", map[string]any{"message": "must discard"}, "out", 1)
	if err := restarted.Finish(sessionID, &engine.TurnStopped{StopReason: "complete"}); err != nil {
		t.Fatal(err)
	}
	blocked := restarted.sealedPath(sessionID, 2)
	if err := os.Remove(blocked); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(blocked, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(blocked, "block"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	restarted.applyPolicy(false, "")
	if pending := restarted.states[sessionID].PolicyPending; pending == nil || !pending.Discard {
		t.Fatal("discard decision was not persisted before cleanup")
	}
	recovered := reopen(t, restarted)
	if metadata, turns := recovered.workDue(sessionID, time.Now()); metadata || turns {
		t.Fatal("policy reenable bypassed incomplete cleanup")
	}
	if err := os.RemoveAll(blocked); err != nil {
		t.Fatal(err)
	}
	recovered.applyPolicy(true, "")
	if st := recovered.states[sessionID]; st.NextTurn != 2 || st.PolicyPending != nil || st.BuiltThrough != 1 {
		t.Fatalf("restart lost the discard boundary: %+v", st)
	}
	stat, err := os.Stat(recovered.eventPath(sessionID, recovered.states[sessionID]))
	if err != nil {
		t.Fatal(err)
	}
	if err := recovered.Begin(Begin{Info: info, Seq: 1, Offset: stat.Size()}); err != nil {
		t.Fatal(err)
	}
	appendEvent(t, recovered, "session/sendMessage", map[string]any{"message": "after cleanup"}, "out", 2)
	finished(t, recovered)
	if report(t, recovered, 2).Input.Text != "after cleanup" {
		t.Fatal("discarded context contaminated the next turn")
	}
}

func TestPolicyPendingKeepsEventLogUntilDeletionIsSafe(t *testing.T) {
	s, info := fixture(t, nil)
	restarted, err := New(s.opts)
	if err != nil {
		t.Fatal(err)
	}
	defer restarted.Stop()
	start(t, restarted, info)
	appendEvent(t, restarted, "session/sendMessage", map[string]any{"message": "before policy"}, "out", 1)
	if err := restarted.Finish(sessionID, &engine.TurnStopped{StopReason: "complete"}); err != nil {
		t.Fatal(err)
	}
	if err := restarted.Deleted(sessionID); err == nil {
		t.Fatal("deletion would remove events before provisional reports can be built")
	}
	restarted.applyPolicy(true, "")
	if err := restarted.Deleted(sessionID); err != nil {
		t.Fatal(err)
	}
	if report(t, restarted, 1).Input.Text != "before policy" {
		t.Fatal("deletion lost the new input")
	}
}

func TestPolicyDecisionDuringPendingTurn(t *testing.T) {
	for _, enabled := range []bool{false, true} {
		s, info := fixture(t, nil)
		restarted, err := New(s.opts)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(restarted.Stop)
		start(t, restarted, info)
		appendEvent(t, restarted, "session/sendMessage", map[string]any{"message": "still running"}, "out", 1)
		restarted.applyPolicy(enabled, "")
		if restarted.HasPending(sessionID) != enabled {
			t.Fatal("policy decision did not apply to the provisional pending turn")
		}
		finished(t, restarted)
		if st := restarted.states[sessionID]; enabled && st.BuiltThrough != 1 || !enabled && (st.NextTurn != 1 || st.BuiltThrough != 0) {
			t.Fatalf("pending turn crossed its policy decision: %+v", st)
		}
	}
}
