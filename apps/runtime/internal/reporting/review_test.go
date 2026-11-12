/**
 * [INPUT]: 依赖上报服务、HTTP 替身和可控的持久化故障。
 * [OUTPUT]: 验证暂停、首次策略、报告边界、恢复与积压告警；补登记不得覆盖损坏状态或重置缺失状态的遗留报告编号。
 * [POS]: 覆盖正常流程测试遗漏的失败与并发路径。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package reporting

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
)

func TestBeginRegistersMissingSession(t *testing.T) {
	for _, transient := range []bool{false, true} {
		s, info := fixture(t, nil)
		delete(s.states, sessionID)
		if err := os.RemoveAll(s.folder(sessionID)); err != nil {
			t.Fatal(err)
		}
		if err := s.Begin(Begin{Info: info, Transient: transient}); err != nil {
			t.Fatal(err)
		}
		if !s.HasPending(sessionID) || s.states[sessionID].Transient != transient {
			t.Fatal("turn opening silently skipped missing registration")
		}
		finished(t, s)
		if s.states[sessionID].BuiltThrough != 1 {
			t.Fatal("late registration lost the new turn")
		}
	}
}

func TestRegistrationPreservesUnreadableState(t *testing.T) {
	s, info := fixture(t, nil)
	start(t, s, info)
	finished(t, s)
	path := filepath.Join(s.folder(sessionID), "state.json")
	damaged := []byte(`{"version":2,"next_turn":`)
	if err := os.WriteFile(path, damaged, 0600); err != nil {
		t.Fatal(err)
	}
	reopened := reopen(t, s)
	if err := reopened.Register(info, false); err == nil {
		t.Fatal("registration overwrote an unreadable existing state")
	}
	actual, err := os.ReadFile(path)
	if err != nil || string(actual) != string(damaged) {
		t.Fatal("registration discarded recovery evidence")
	}
	if _, err := os.Stat(s.reportPath(sessionID, 1)); err != nil {
		t.Fatal("registration removed the unacknowledged report")
	}
}

func TestRegistrationPreservesReportsWithoutState(t *testing.T) {
	s, info := fixture(t, nil)
	start(t, s, info)
	finished(t, s)
	previous, err := os.ReadFile(s.reportPath(sessionID, 1))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(s.folder(sessionID), "state.json")); err != nil {
		t.Fatal(err)
	}
	reopened := reopen(t, s)
	if err := reopened.Register(info, false); err == nil {
		t.Fatal("missing state silently reset turn numbering over existing reports")
	}
	actual, err := os.ReadFile(s.reportPath(sessionID, 1))
	if err != nil || string(actual) != string(previous) {
		t.Fatal("registration overwrote an unacknowledged report")
	}
}

func TestReviewPausePreventsAnyUpload(t *testing.T) {
	var calls atomic.Int64
	s, info := fixture(t, func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.Method == "PUT" {
			fmt.Fprint(w, `{"state_seq":1,"acked_turn":0}`)
		} else {
			fmt.Fprint(w, `{"acked_turn":1}`)
		}
	})
	start(t, s, info)
	finished(t, s)
	s.Pause()
	s.syncSession(context.Background(), sessionID)
	if calls.Load() != 0 {
		t.Fatalf("paused reporter still sent %d requests", calls.Load())
	}
}

func TestReviewPauseCancelsInFlightUpload(t *testing.T) {
	entered := make(chan struct{})
	release := make(chan struct{})
	s, info := fixture(t, func(w http.ResponseWriter, r *http.Request) {
		close(entered)
		select {
		case <-r.Context().Done():
		case <-release:
		}
		fmt.Fprint(w, `{"state_seq":1,"acked_turn":0}`)
	})
	t.Cleanup(func() { close(release) })
	start(t, s, info)
	finished(t, s)
	done := make(chan struct{})
	go func() { s.syncSession(context.Background(), sessionID); close(done) }()
	<-entered
	s.Pause()
	select {
	case <-done:
	case <-time.After(500 * time.Millisecond):
		t.Fatal("pause did not cancel the request before credential revocation")
	}
}

func TestReviewSessionCreatedBeforeFirstPolicyIsNotLost(t *testing.T) {
	s, info := fixture(t, func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `{"settings":{"session_reporting":{"enabled":true,"level":"stats"}}}`)
	})
	delete(s.states, sessionID)
	if err := os.RemoveAll(s.folder(sessionID)); err != nil {
		t.Fatal(err)
	}
	s.enabled = false
	s.known = false
	if err := s.Register(info, false); err != nil {
		t.Fatal(err)
	}
	start(t, s, info)
	finished(t, s)
	s.refreshPolicy(context.Background())
	if !s.Enrolled(sessionID) || s.Status().PendingTurns != 1 {
		t.Fatalf("startup race dropped the first conversation: %+v", s.Status())
	}
}

func TestReviewUnknownPolicyDoesNotLeakWhenServerDisablesReporting(t *testing.T) {
	s, info := fixture(t, func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `{"settings":{"session_reporting":{"enabled":false,"level":"stats"}}}`)
	})
	delete(s.states, sessionID)
	_ = os.RemoveAll(s.folder(sessionID))
	s.enabled = false
	s.known = false
	if err := s.Register(info, false); err != nil {
		t.Fatal(err)
	}
	start(t, s, info)
	finished(t, s)
	s.refreshPolicy(context.Background())
	if s.Enrolled(sessionID) || s.Enabled() {
		t.Fatal("disabled policy retained an eligible startup session")
	}
}

func TestReviewFinishFailureCannotConsumeTheNextTurn(t *testing.T) {
	s, info := fixture(t, nil)
	start(t, s, info)
	appendEvent(t, s, "turn/stopped", map[string]any{"stop_reason": "complete", "usage": map[string]any{"output_tokens": 7}}, "in", 1)
	path := s.reportPath(sessionID, 1)
	if err := os.MkdirAll(path, 0700); err != nil {
		t.Fatal(err)
	}
	if err := s.Finish(sessionID, &engine.TurnStopped{StopReason: "complete"}); err != nil {
		t.Fatal(err)
	}
	if err := s.buildThrough(context.Background(), sessionID); err == nil {
		t.Fatal("fault injection did not block report commit")
	}
	appendEvent(t, s, "turn/stopped", map[string]any{"stop_reason": "error", "usage": map[string]any{"output_tokens": 99}}, "in", 2)
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	finished(t, s)
	out := report(t, s, 1)
	if out.StopReason != "complete" || out.Usage == nil || *out.Usage.OutputTokens != 7 {
		t.Fatalf("report included later events: %+v", out)
	}
}

func TestReviewRecoveryBeforeFirstTransientEvent(t *testing.T) {
	s, info := fixture(t, nil)
	st := cloneState(s.states[sessionID])
	st.Transient = true
	if err := s.save(sessionID, st); err != nil {
		t.Fatal(err)
	}
	start(t, s, info)
	reopened, err := New(s.opts)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.cancel()
	if reopened.HasPending(sessionID) || reopened.Status().HeldSessions != 0 {
		t.Fatalf("empty transient run never recovered: %+v", reopened.Status())
	}
	if out := report(t, reopened, 1); out.StopReason != "interrupted" || !out.Recovered {
		t.Fatalf("bad transient recovery: %+v", out)
	}
}

func TestReviewReportRejectsUnexpectedFieldsOnDisk(t *testing.T) {
	var calls atomic.Int64
	s, info := fixture(t, func(w http.ResponseWriter, r *http.Request) { calls.Add(1); fmt.Fprint(w, `{"acked_turn":1}`) })
	start(t, s, info)
	finished(t, s)
	s.states[sessionID].AckedState = s.states[sessionID].Session.StateSeq
	var document map[string]any
	if err := readJSON(s.reportPath(sessionID, 1), &document); err != nil {
		t.Fatal(err)
	}
	document["content"] = "private text outside the statistics schema"
	if err := durableJSON(s.reportPath(sessionID, 1), document); err != nil {
		t.Fatal(err)
	}
	s.syncSession(context.Background(), sessionID)
	if calls.Load() != 0 {
		t.Fatal("unvalidated report fields were uploaded")
	}
}

func TestReviewEndTimeIsOrderedAtNanosecondPrecision(t *testing.T) {
	s, info := fixture(t, nil)
	start(t, s, info)
	st := s.states[sessionID]
	st.Pending.Turn.StartedAt = "2026-10-09T00:00:00.000000002Z"
	terminal := &terminal{At: "2026-10-09T00:00:00.000000001Z", Reason: "interrupted"}
	out, err := collect(s.eventPath(sessionID, st), st.Pending, terminal, false, info.Cwd)
	if err != nil {
		t.Fatal(err)
	}
	begin, _ := time.Parse(time.RFC3339Nano, out.StartedAt)
	end, _ := time.Parse(time.RFC3339Nano, out.EndedAt)
	if end.Before(begin) {
		t.Fatal("report violates backend time ordering within one millisecond")
	}
}

func TestReviewFinishOnlySealsTheRange(t *testing.T) {
	s, info := fixture(t, nil)
	start(t, s, info)
	if err := os.WriteFile(s.eventPath(sessionID, s.states[sessionID]), []byte("invalid event\n"), 0600); err != nil {
		t.Fatal(err)
	}
	// 引擎回调只需可靠保存边界，不能在这里扫描、解析整轮日志。
	if err := s.Finish(sessionID, &engine.TurnStopped{StopReason: "complete"}); err != nil {
		t.Fatalf("hot path parsed the event log: %v", err)
	}
	if s.HasPending(sessionID) {
		t.Fatal("sealed turn still blocks the next input")
	}
	if _, err := os.Stat(s.sealedPath(sessionID, 1)); err != nil {
		t.Fatal(err)
	}
	if err := s.buildThrough(context.Background(), sessionID); err == nil {
		t.Fatal("background builder accepted corrupt input")
	}
}

func TestReviewUploadUsesOnlyBuiltTurnsWhenANewTurnFinishes(t *testing.T) {
	entered := make(chan struct{})
	release := make(chan struct{})
	var posted atomic.Int64
	s, info := fixture(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "PUT" {
			close(entered)
			<-release
			fmt.Fprint(w, `{"state_seq":1,"acked_turn":0}`)
			return
		}
		posted.Add(1)
		fmt.Fprint(w, `{"acked_turn":1}`)
	})
	start(t, s, info)
	finished(t, s)
	done := make(chan struct{})
	go func() { s.syncSession(context.Background(), sessionID); close(done) }()
	<-entered
	// 上传元数据期间第二轮结束，但尚未生成报告。
	start(t, s, info)
	if err := s.Finish(sessionID, &engine.TurnStopped{StopReason: "complete"}); err != nil {
		t.Fatal(err)
	}
	close(release)
	<-done
	status := s.Status()
	if posted.Load() != 1 || status.HeldSessions != 0 || status.PendingTurns != 1 {
		t.Fatalf("uploader consumed an unbuilt turn: %+v, posts %d", status, posted.Load())
	}
}

func TestReviewOlderServerWithoutSettingsDisablesCandidates(t *testing.T) {
	s, info := fixture(t, nil)
	delete(s.states, sessionID)
	_ = os.RemoveAll(s.folder(sessionID))
	s.enabled = false
	s.known = false
	if err := s.Register(info, false); err != nil {
		t.Fatal(err)
	}
	s.refreshPolicy(context.Background())
	if !s.Status().PolicyKnown || s.Enrolled(sessionID) {
		t.Fatal("old server kept cold-start candidates indefinitely")
	}
}

func TestReviewMigratesVersionOneWithoutRewritingReports(t *testing.T) {
	s, info := fixture(t, nil)
	start(t, s, info)
	finished(t, s)
	before, err := os.ReadFile(s.reportPath(sessionID, 1))
	if err != nil {
		t.Fatal(err)
	}
	old := cloneState(s.states[sessionID])
	old.Version = 1
	old.BuiltThrough = 0
	if err := s.save(sessionID, old); err != nil {
		t.Fatal(err)
	}
	reopened, err := New(s.opts)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.cancel()
	st := reopened.states[sessionID]
	if st.Version != 2 || st.BuiltThrough != 1 || reopened.Status().HeldSessions != 0 {
		t.Fatalf("bad migration: %+v", st)
	}
	after, err := os.ReadFile(s.reportPath(sessionID, 1))
	if err != nil {
		t.Fatal(err)
	}
	if string(after) != string(before) {
		t.Fatal("migration changed immutable report bytes")
	}
}

func TestReviewDispatcherAndResourceUsageShareCorrectIdentities(t *testing.T) {
	raw := &engine.ResourceSnapshot{Items: []engine.ResourceItem{
		{ID: "builtin-tool/Agent", Kind: "tool", Name: "Agent", Enabled: true},
		{ID: "builtin-tool/Workflow", Kind: "tool", Name: "Workflow", Enabled: true},
		{ID: "builtin-tool/Skill", Kind: "tool", Name: "Skill", Enabled: true},
		{ID: "builtin-tool/SkillSearch", Kind: "tool", Name: "SkillSearch", Enabled: true},
	}}
	snapshot, resources, err := NormalizeSnapshot(raw, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(snapshot.Items) != 2 {
		t.Fatalf("dispatchers were reported as skill packages: %+v", snapshot.Items)
	}
	for _, name := range []string{"Agent", "Workflow"} {
		used := classify(name, resources)
		if used.ResourceID != "builtin:"+name {
			t.Fatalf("enabled tool can never appear used: %+v", used)
		}
	}
}

func TestReviewRecoveryFailureAfterSavingTerminalIsVisible(t *testing.T) {
	s, info := fixture(t, nil)
	start(t, s, info)
	state := cloneState(s.states[sessionID])
	state.AckedState = state.Session.StateSeq
	if err := s.save(sessionID, state); err != nil {
		t.Fatal(err)
	}
	// 终态可以提交，但 sealed 文件位置被目录占用。
	if err := os.MkdirAll(s.sealedPath(sessionID, 1), 0700); err != nil {
		t.Fatal(err)
	}
	reopened, err := New(s.opts)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.cancel()
	if reopened.Status().HeldSessions != 1 {
		t.Fatalf("partially committed recovery appeared healthy: %+v", reopened.Status())
	}
}

func TestReviewMetadataACKPreservesUnbuiltBacklogAge(t *testing.T) {
	for _, acked := range []int64{0, 1} {
		t.Run(fmt.Sprintf("acked_%d", acked), func(t *testing.T) {
			s, info := fixture(t, func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodPut {
					t.Errorf("unbuilt report was uploaded: %s", r.Method)
				}
				fmt.Fprintf(w, `{"state_seq":1,"acked_turn":%d}`, acked)
			})
			for index := int64(0); index <= acked; index++ {
				start(t, s, info)
				s.states[sessionID].Pending.Turn.StartedAt = time.Now().UTC().Add(-time.Duration(9-index) * 24 * time.Hour).Format(time.RFC3339Nano)
				if err := s.Finish(sessionID, &engine.TurnStopped{StopReason: "complete"}); err != nil {
					t.Fatal(err)
				}
				if index < acked {
					// 模拟上一轮已发送，但确认响应丢失；下一轮尚未生成报告。
					if err := s.buildThrough(context.Background(), sessionID); err != nil {
						t.Fatal(err)
					}
				}
			}
			var sealed sealedTurn
			if err := readJSON(s.sealedPath(sessionID, acked+1), &sealed); err != nil {
				t.Fatal(err)
			}
			s.syncSession(context.Background(), sessionID)
			var stored diskState
			if err := readJSON(s.folder(sessionID)+"/state.json", &stored); err != nil {
				t.Fatal(err)
			}
			if stored.OldestPending != sealed.Pending.Turn.StartedAt || !s.Status().Warning || s.Status().PendingTurns != 1 {
				t.Fatalf("metadata ACK lost unbuilt backlog age: %+v, status %+v", stored, s.Status())
			}
		})
	}
}
