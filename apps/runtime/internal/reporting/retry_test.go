/**
 * [INPUT]: 依赖 HTTP 替身、持久化报告与重启夹具。
 * [OUTPUT]: 验证设备证明与在途 403 交错时恢复首轮上传，其他退避继续生效，并覆盖旧 forbidden 状态。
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

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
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
	s.retryAfterDeviceBound()
	s.syncSession(context.Background(), sessionID)
	if posts.Load() != 2 || s.states[sessionID].AckedTurn != 2 || s.Status().HeldSessions != 0 || s.Status().PendingTurns != 0 {
		t.Fatalf("server recovery did not drain both turns: %+v", s.Status())
	}
}

func TestDeviceBoundDuringFirstRegistrationRetriesAndUploadsFirstTurn(t *testing.T) {
	firstPut := make(chan struct{})
	proofDone := make(chan struct{})
	var puts, posts atomic.Int64
	s, info := fixture(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-MAI-Machine-ID") != machineID {
			t.Error("session upload used the wrong device")
		}
		switch r.Method {
		case http.MethodPut:
			if puts.Add(1) == 1 {
				close(firstPut)
				select {
				case <-proofDone:
				case <-r.Context().Done():
					return
				}
				w.WriteHeader(http.StatusForbidden)
				fmt.Fprint(w, `{"error":{"code":"device_identity_required"}}`)
				return
			}
			fmt.Fprint(w, `{"state_seq":1,"acked_turn":0}`)
		case http.MethodPost:
			posts.Add(1)
			fmt.Fprint(w, `{"acked_turn":1}`)
		}
	})
	start(t, s, info)
	finished(t, s)
	s.nextDevice, s.nextPolicy = time.Now().Add(time.Hour), time.Now().Add(time.Hour)
	s.Start()
	t.Cleanup(s.Stop)
	select {
	case <-firstPut:
	case <-time.After(10 * time.Second):
		t.Fatal("session registration did not start")
	}
	// 服务端已完成绑定，但绑定前发出的 PUT 可能更晚才返回 403。
	s.DeviceBound()
	close(proofDone)
	deadline := time.Now().Add(15 * time.Second)
	for s.Status().PendingTurns > 0 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if got := s.Status(); puts.Load() != 2 || posts.Load() != 1 || got.PendingTurns != 0 || got.HeldSessions != 0 {
		t.Fatalf("first session and turn did not recover after proof: puts=%d posts=%d status=%+v", puts.Load(), posts.Load(), got)
	}
}

func TestDeviceBoundPreservesUnrelatedBackoff(t *testing.T) {
	s, _ := fixture(t, nil)
	key := uploadKey{sessionID, uploadMetadata}
	s.failed(sessionID, uploadMetadata, &controlplane.Error{Status: 403, Code: "device_identity_required"})
	for _, failure := range []*controlplane.Error{
		{Status: 503, Code: "unavailable"},
		{Status: 403, Code: "permission_denied"},
		{Status: 429, RetryAfter: time.Minute},
	} {
		s.failed(sessionID, uploadMetadata, failure)
		until, global := s.retry[key], s.globalRetry
		s.retryAfterDeviceBound()
		if !until.After(time.Now()) || s.retry[key] != until || s.globalRetry != global {
			t.Fatalf("binding reset unrelated HTTP %d backoff", failure.Status)
		}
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
