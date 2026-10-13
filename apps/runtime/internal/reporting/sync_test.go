/**
 * [INPUT]: 依赖后台生成器、上传队列与 HTTP 替身。
 * [OUTPUT]: 验证元数据发送不等待报告构建，以及错误作用域的隔离；被拒报告按最大退避重试并在重启后自愈。
 * [POS]: 覆盖标题、轮次和确认游标之间的传输边界。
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
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
)

func metadataServer(t *testing.T, received chan<- Session) http.HandlerFunc {
	t.Helper()
	return func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/settings":
			fmt.Fprint(w, `{"settings":{"session_reporting":{"enabled":true,"level":"stats"}}}`)
		case "/api/v1/endpoints/" + machineID:
			fmt.Fprint(w, `{}`)
		case "/api/v1/sessions/" + sessionID:
			var metadata Session
			if err := json.NewDecoder(r.Body).Decode(&metadata); err != nil {
				t.Error(err)
				w.WriteHeader(400)
				return
			}
			received <- metadata
			fmt.Fprintf(w, `{"state_seq":%d,"acked_turn":0}`, metadata.StateSeq)
		default:
			t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(500)
		}
	}
}

func TestMetadataUploadDoesNotWaitForBuildGate(t *testing.T) {
	received := make(chan Session, 4)
	s, info := fixture(t, metadataServer(t, received))
	start(t, s, info)
	if err := s.Finish(sessionID, &engine.TurnStopped{StopReason: "complete"}); err != nil {
		t.Fatal(err)
	}
	info.Title, info.TitleSource = ptr("构建期间改名"), "user"
	if err := s.Update(info); err != nil {
		t.Fatal(err)
	}
	// 模拟生成器正在处理大型日志，上传线程不能等待生成器的锁。
	<-s.buildGate
	defer func() { s.buildGate <- struct{}{} }()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	s.syncSession(ctx, sessionID)
	select {
	case metadata := <-received:
		if value(metadata.Title) != "构建期间改名" || metadata.StateSeq != 2 {
			t.Fatalf("wrong metadata: %+v", metadata)
		}
	default:
		t.Fatal("title upload waited for report construction")
	}
	if st := s.states[sessionID]; st.AckedState != 2 || st.BuiltThrough != 0 || st.AckedTurn != 0 {
		t.Fatalf("metadata ACK changed report progress: %+v", st)
	}
}

func TestBuildFailureDoesNotHoldLaterTitleUpdates(t *testing.T) {
	received := make(chan Session, 8)
	s, info := fixture(t, metadataServer(t, received))
	start(t, s, info)
	if err := os.WriteFile(s.eventPath(sessionID, s.states[sessionID]), []byte("invalid event\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := s.Finish(sessionID, &engine.TurnStopped{StopReason: "complete"}); err != nil {
		t.Fatal(err)
	}
	s.Start()
	defer s.Stop()
	deadline := time.Now().Add(5 * time.Second)
	for s.Status().HeldSessions == 0 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if s.Status().HeldSessions != 1 {
		t.Fatal("injected build failure was not visible")
	}
	info.Title, info.TitleSource = ptr("报告损坏后改名"), "user"
	if err := s.Update(info); err != nil {
		t.Fatal(err)
	}
	timer := time.NewTimer(6 * time.Second)
	defer timer.Stop()
	for {
		select {
		case metadata := <-received:
			if value(metadata.Title) != "报告损坏后改名" {
				continue
			}
			// 等待客户端保存 HTTP 确认，不能只以服务端收到请求作为成功依据。
			deadline := time.Now().Add(2 * time.Second)
			for {
				s.mu.Lock()
				acked := s.states[sessionID].AckedState == metadata.StateSeq
				s.mu.Unlock()
				if acked {
					break
				}
				if time.Now().After(deadline) {
					t.Fatal("metadata ACK was not committed")
				}
				time.Sleep(10 * time.Millisecond)
			}
			if status := s.Status(); status.HeldSessions != 1 || status.PendingTurns != 1 {
				t.Fatalf("title success hid the report failure: %+v", status)
			}
			return
		case <-timer.C:
			t.Fatal("report failure prevented a later title update")
		}
	}
}

func TestTurnFailureDoesNotResetOrBlockMetadata(t *testing.T) {
	for _, tc := range []struct {
		name   string
		status int
		code   string
		held   bool
	}{
		{"conflict", 409, "report_conflict", true},
		{"snapshot", 400, "unknown_resources_snapshot", true},
		{"invalid facts", 400, "invalid_state", true},
		{"temporary server failure", 503, "unavailable", false},
		{"corrupt local report", 0, "reporting_invalid_report", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			received := make(chan Session, 8)
			metadata := metadataServer(t, received)
			var posts atomic.Int64
			s, info := fixture(t, func(w http.ResponseWriter, r *http.Request) {
				if strings.HasSuffix(r.URL.Path, "/turns") {
					posts.Add(1)
					w.WriteHeader(tc.status)
					fmt.Fprintf(w, `{"error":{"code":%q}}`, tc.code)
					return
				}
				metadata(w, r)
			})
			start(t, s, info)
			finished(t, s)
			if tc.status == 0 {
				if err := os.WriteFile(s.reportPath(sessionID, 1), []byte(`{"turn_index":1,"content":"private"}`), 0600); err != nil {
					t.Fatal(err)
				}
			}
			s.syncSession(context.Background(), sessionID)
			<-received
			key := uploadKey{sessionID, uploadTurns}
			retry, attempts := s.retry[key], s.attempts[key]
			info.Title, info.TitleSource = ptr("统计失败后改名"), "user"
			if err := s.Update(info); err != nil {
				t.Fatal(err)
			}
			s.syncSession(context.Background(), sessionID)
			select {
			case latest := <-received:
				if value(latest.Title) != "统计失败后改名" {
					t.Fatalf("wrong title: %+v", latest)
				}
			default:
				t.Fatal("report error blocked the new title")
			}
			st := s.states[sessionID]
			if st.Held != "" || (st.TurnHeld != "") != tc.held || st.AckedState != 2 || st.AckedTurn != 0 {
				t.Fatalf("error scopes or ACKs changed: %+v", st)
			}
			if s.retry[key] != retry || s.attempts[key] != attempts || s.Status().Error == "" {
				t.Fatal("metadata success reset the report failure or its backoff")
			}
			if _, err := os.Stat(s.reportPath(sessionID, 1)); err != nil {
				t.Fatalf("unacknowledged report was removed: %v", err)
			}
			wantPosts := int64(1)
			if tc.status == 0 {
				wantPosts = 0
			}
			if posts.Load() != wantPosts {
				t.Fatal("title changes retried held or backed-off report data")
			}
			if tc.held {
				reopened, err := New(s.opts)
				if err != nil {
					t.Fatal(err)
				}
				defer reopened.Stop()
				reopened.applyPolicy(true, "")
				info.Title = ptr("重启后再次改名")
				if err := reopened.Update(info); err != nil {
					t.Fatal(err)
				}
				reopened.syncSession(context.Background(), sessionID)
				// 重启后内存里的退避消失，被拒的报告立即重试一次；仍被拒则保留标记并回到最大退避。
				if tc.status != 0 {
					wantPosts++
				}
				if len(received) != 1 || value((<-received).Title) != "重启后再次改名" || reopened.states[sessionID].TurnHeld != tc.code || posts.Load() != wantPosts {
					t.Fatal("restart lost the scoped report hold or skipped its retry")
				}
			}
		})
	}
}

func TestRejectedReportsRetryAfterBackoffAndRestart(t *testing.T) {
	received := make(chan Session, 8)
	metadata := metadataServer(t, received)
	var posts atomic.Int64
	var accept atomic.Bool
	s, info := fixture(t, func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasSuffix(r.URL.Path, "/turns") {
			metadata(w, r)
			return
		}
		posts.Add(1)
		if !accept.Load() {
			// 旧服务端严格解码，带新字段的报告整批被拒。
			w.WriteHeader(400)
			fmt.Fprint(w, `{"error":{"code":"invalid_request"}}`)
			return
		}
		fmt.Fprint(w, `{"acked_turn":1,"accepted":1,"duplicates":0,"snapshots_acked":[]}`)
	})
	start(t, s, info)
	finished(t, s)
	s.syncSession(context.Background(), sessionID)
	<-received
	key := uploadKey{sessionID, uploadTurns}
	if st := s.states[sessionID]; st.TurnHeld != "invalid_request" || posts.Load() != 1 || time.Until(s.retry[key]) < retryMaximum-time.Second {
		t.Fatalf("rejected report not held with the maximum backoff: %+v %v", st, s.retry[key])
	}
	s.syncSession(context.Background(), sessionID)
	if posts.Load() != 1 {
		t.Fatal("held report retried before its backoff elapsed")
	}
	s.retry[key] = time.Now().Add(-time.Second)
	s.syncSession(context.Background(), sessionID)
	if posts.Load() != 2 || s.states[sessionID].TurnHeld != "invalid_request" || time.Until(s.retry[key]) < retryMaximum-time.Second {
		t.Fatal("held report was not retried after the backoff, or the hold was dropped")
	}
	// 服务端升级后，重启的 runtime 立即重试并补传，不需要人工清理本机状态。
	accept.Store(true)
	reopened, err := New(s.opts)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Stop()
	reopened.applyPolicy(true, "")
	reopened.syncSession(context.Background(), sessionID)
	st := reopened.states[sessionID]
	if posts.Load() != 3 || st.TurnHeld != "" || st.AckedTurn != 1 || reopened.Status().Error != "" {
		t.Fatalf("upgraded server did not heal the held session: %+v", st)
	}
	if _, err := os.Stat(s.reportPath(sessionID, 1)); !os.IsNotExist(err) {
		t.Fatal("acknowledged report was not cleaned")
	}
}

func TestWholeSessionFailuresStillBlockMetadata(t *testing.T) {
	for _, tc := range []struct {
		code   string
		status int
	}{
		{"not_host", 409},
		{"session_owned_by_other", 403},
		{"session_not_registered", 410},
		{"reporting_disabled", 403},
		{"rate_limited", 429},
		{"unauthorized", 401},
	} {
		t.Run(tc.code, func(t *testing.T) {
			received := make(chan Session, 4)
			metadata := metadataServer(t, received)
			s, info := fixture(t, func(w http.ResponseWriter, r *http.Request) {
				if strings.HasSuffix(r.URL.Path, "/turns") {
					w.Header().Set("Retry-After", "120")
					w.WriteHeader(tc.status)
					fmt.Fprintf(w, `{"error":{"code":%q}}`, tc.code)
					return
				}
				metadata(w, r)
			})
			start(t, s, info)
			finished(t, s)
			s.syncSession(context.Background(), sessionID)
			<-received
			info.Title, info.TitleSource = ptr("不应发送"), "user"
			if err := s.Update(info); err != nil {
				t.Fatal(err)
			}
			s.syncSession(context.Background(), sessionID)
			if len(received) != 0 {
				t.Fatal("title upload bypassed a whole-session failure")
			}
		})
	}
}

func TestMetadataRegistrationMustPrecedeTurns(t *testing.T) {
	var reject atomic.Bool
	reject.Store(true)
	received := make(chan string, 8)
	s, info := fixture(t, func(w http.ResponseWriter, r *http.Request) {
		received <- r.Method
		if r.Method == http.MethodPut {
			if reject.Load() {
				w.WriteHeader(503)
				fmt.Fprint(w, `{}`)
				return
			}
			fmt.Fprint(w, `{"state_seq":1,"acked_turn":0}`)
			return
		}
		fmt.Fprint(w, `{"acked_turn":1}`)
	})
	start(t, s, info)
	finished(t, s)
	s.syncSession(context.Background(), sessionID)
	s.syncSession(context.Background(), sessionID)
	if len(received) != 1 || <-received != http.MethodPut || s.states[sessionID].AckedTurn != 0 {
		t.Fatal("turns were posted without acknowledged registration")
	}
	reject.Store(false)
	delete(s.retry, uploadKey{sessionID, uploadMetadata})
	s.syncSession(context.Background(), sessionID)
	if len(received) != 2 || <-received != http.MethodPut || <-received != http.MethodPost || s.states[sessionID].AckedTurn != 1 {
		t.Fatal("registration did not release the queued report")
	}
}

func TestTitlesCanArriveAfterEachAcknowledgedTurn(t *testing.T) {
	var acked atomic.Int64
	received := make(chan string, 8)
	s, info := fixture(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPut {
			var metadata Session
			if err := json.NewDecoder(r.Body).Decode(&metadata); err != nil {
				t.Error(err)
				w.WriteHeader(400)
				return
			}
			received <- "title:" + value(metadata.Title)
			fmt.Fprintf(w, `{"state_seq":%d,"acked_turn":%d}`, metadata.StateSeq, acked.Load())
			return
		}
		gzipReader, err := gzip.NewReader(r.Body)
		if err != nil {
			t.Error(err)
			w.WriteHeader(400)
			return
		}
		defer gzipReader.Close()
		var payload struct {
			Turns []Turn `json:"turns"`
		}
		if err := json.NewDecoder(gzipReader).Decode(&payload); err != nil || len(payload.Turns) != 1 {
			t.Errorf("unexpected turn payload: %+v %v", payload, err)
			w.WriteHeader(400)
			return
		}
		acked.Store(payload.Turns[0].Index)
		received <- fmt.Sprintf("turn:%d", acked.Load())
		fmt.Fprintf(w, `{"acked_turn":%d}`, acked.Load())
	})
	s.syncSession(context.Background(), sessionID)
	if <-received != "title:" {
		t.Fatal("missing initial registration")
	}
	for index, title := range []string{"第一轮标题", "第二轮标题"} {
		start(t, s, info)
		finished(t, s)
		s.syncSession(context.Background(), sessionID)
		if len(received) != 1 || <-received != fmt.Sprintf("turn:%d", index+1) {
			t.Fatal("turn completion forced an unnecessary title PUT")
		}
		info.Title, info.TitleSource = ptr(title), "agent"
		if err := s.Update(info); err != nil {
			t.Fatal(err)
		}
		s.syncSession(context.Background(), sessionID)
		if len(received) != 1 || <-received != "title:"+title {
			t.Fatal("late title was not uploaded on its own")
		}
		if err := s.Update(info); err != nil {
			t.Fatal(err)
		}
		s.syncSession(context.Background(), sessionID)
		if len(received) != 0 {
			t.Fatal("unchanged title uploaded again")
		}
	}
	if st := s.states[sessionID]; st.AckedState != 3 || st.AckedTurn != 2 {
		t.Fatalf("metadata version was coupled to turn index: %+v", st)
	}
}

func TestOldReportHoldsMigrateWithoutChangingSnapshots(t *testing.T) {
	for _, tc := range []struct {
		reason      string
		allowsTitle bool
	}{
		{"local_build_failed", true}, {"local_recovery_failed", true},
		{"report_conflict", true}, {"reporting_invalid_report", true},
		{"not_host", false}, {"state_conflict", false}, {"invalid_state", false},
	} {
		t.Run(tc.reason, func(t *testing.T) {
			received := make(chan Session, 4)
			s, info := fixture(t, metadataServer(t, received))
			st := cloneState(s.states[sessionID])
			st.Held = tc.reason
			if err := s.save(sessionID, st); err != nil {
				t.Fatal(err)
			}
			before, _ := json.Marshal(st.Session)
			reopened, err := New(s.opts)
			if err != nil {
				t.Fatal(err)
			}
			defer reopened.Stop()
			after, _ := json.Marshal(reopened.states[sessionID].Session)
			if string(before) != string(after) {
				t.Fatal("error migration changed the retry payload")
			}
			reopened.applyPolicy(true, "")
			info.Title, info.TitleSource = ptr("恢复后的标题"), "user"
			if err := reopened.Update(info); err != nil {
				t.Fatal(err)
			}
			reopened.syncSession(context.Background(), sessionID)
			if (len(received) == 1) != tc.allowsTitle || reopened.Status().HeldSessions != 1 {
				t.Fatalf("legacy hold migrated incorrectly: %+v", reopened.Status())
			}
		})
	}
}
