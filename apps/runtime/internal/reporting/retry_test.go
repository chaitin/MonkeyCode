/**
 * [INPUT]: 依赖 HTTP 替身、持久化报告与重启夹具。
 * [OUTPUT]: 验证 HTTP 403 后自动重试并续传新旧轮次，以及旧 forbidden 状态重新登记后恢复上传。
 * [POS]: 约束上报失败后的恢复；已保存的报告和会话快照必须原样重试。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package reporting

import (
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"sync/atomic"
	"testing"
	"time"
)

func TestForbiddenResponsePreservesNewTurnsForRetry(t *testing.T) {
	var acceptReports atomic.Bool
	var posts atomic.Int64
	s, info := fixture(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPut {
			fmt.Fprint(w, `{"state_seq":1,"acked_turn":0}`)
			return
		}
		posts.Add(1)
		if !acceptReports.Load() {
			w.WriteHeader(http.StatusForbidden)
			fmt.Fprint(w, `{"error":{"code":"device_identity_required"}}`)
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
			t.Errorf("recovery did not send both turns: %+v, %v", body.Turns, err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		if body.Turns[0].Index != 1 || body.Turns[1].Index != 2 || body.Turns[0].Input.Text != "first input" || body.Turns[1].Input.Text != "second input" {
			t.Errorf("recovery changed pending inputs: %+v", body.Turns)
		}
		fmt.Fprintf(w, `{"acked_turn":%d}`, body.Turns[1].Index)
	})
	start(t, s, info)
	appendEvent(t, s, "session/sendMessage", map[string]any{"message": "first input"}, "out", 1)
	finished(t, s)
	before := time.Now()
	s.syncSession(context.Background(), sessionID)
	st := s.states[sessionID]
	if st.Held != "" || st.TurnHeld != "device_identity_required" || st.AckedTurn != 0 {
		t.Fatalf("403 response became a permanent ownership conflict: %+v", st)
	}
	key := uploadKey{sessionID, uploadTurns}
	expectRetry(t, s, key, before, retryMaximum)
	first, err := os.ReadFile(s.reportPath(sessionID, 1))
	if err != nil {
		t.Fatal(err)
	}
	// 用户继续对话，旧轮次被拒不能让新轮次丢失或清除退避。
	start(t, s, info)
	appendEvent(t, s, "session/sendMessage", map[string]any{"message": "second input"}, "out", 2)
	finished(t, s)
	s.syncSession(context.Background(), sessionID)
	if posts.Load() != 1 || s.Status().PendingTurns != 2 {
		t.Fatal("new input bypassed backoff or disappeared")
	}
	after, err := os.ReadFile(s.reportPath(sessionID, 1))
	if err != nil || string(first) != string(after) {
		t.Fatal("new input rewrote the rejected report")
	}
	acceptReports.Store(true)
	delete(s.retry, key)
	s.syncSession(context.Background(), sessionID)
	if posts.Load() != 2 || s.states[sessionID].AckedTurn != 2 || s.Status().HeldSessions != 0 || s.Status().PendingTurns != 0 {
		t.Fatalf("server recovery did not drain both turns: %+v", s.Status())
	}
}

func TestLegacyForbiddenRevalidatesRegistration(t *testing.T) {
	for _, registered := range []bool{false, true} {
		t.Run(fmt.Sprintf("registered=%t", registered), func(t *testing.T) {
			requests := make(chan string, 4)
			var original []byte
			s, info := fixture(t, func(w http.ResponseWriter, r *http.Request) {
				requests <- r.Method
				if r.Method == http.MethodPut {
					body, err := io.ReadAll(r.Body)
					if err != nil || string(body) != string(original) {
						t.Error("legacy recovery changed the session snapshot")
					}
					fmt.Fprint(w, `{"state_seq":1,"acked_turn":0}`)
					return
				}
				fmt.Fprint(w, `{"acked_turn":1}`)
			})
			start(t, s, info)
			finished(t, s)
			st := cloneState(s.states[sessionID])
			// 旧版把 PUT 和 POST 的任意 403 都写进 held=forbidden，原始原因已丢失。
			st.Held = "forbidden"
			if registered {
				st.AckedState = st.Session.StateSeq
			}
			if err := s.save(sessionID, st); err != nil {
				t.Fatal(err)
			}
			original, _ = json.Marshal(st.Session)
			reopened := reopen(t, s)
			reopened.syncSession(context.Background(), sessionID)
			if len(requests) != 2 || <-requests != http.MethodPut || <-requests != http.MethodPost {
				t.Fatal("legacy forbidden must revalidate registration before uploading turns")
			}
			if reopened.states[sessionID].AckedTurn != 1 || reopened.Status().HeldSessions != 0 {
				t.Fatalf("legacy forbidden still blocks the session: %+v", reopened.Status())
			}
		})
	}
}
