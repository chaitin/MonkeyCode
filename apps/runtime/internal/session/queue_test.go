/**
 * [INPUT]: 依赖队列的原因码出口、引擎错误类型与协议错误构造。
 * [OUTPUT]: 验证 lastError 原因码归一与迟到停止确认不收掉后续轮次。
 * [POS]: 待发送队列的回归测试；不连接引擎，也不经过界面的翻译表。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package session

import (
	"errors"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func TestStoppedConfirmationDoesNotFinishANewerTurn(t *testing.T) {
	for _, autonomous := range []bool{false, true} {
		name := "prompt"
		if autonomous {
			name = "autonomous"
		}
		t.Run(name, func(t *testing.T) {
			s := newLiveSession(&store.SessionInfo{ID: "session", Status: "running"}, PhaseRunning)
			s.turnGeneration = 2
			if !autonomous {
				s.turn = newTurn()
			}
			turn := s.turn
			m := &Manager{sessions: map[string]*LiveSession{"session": s}}
			m.finishStoppedTurn(s, 1, "interrupted")
			if s.turn != turn || s.phase != PhaseRunning || s.stored.Status != "running" {
				t.Fatal("an old stop confirmation changed the newer turn")
			}
		})
	}
}

func TestErrorReasonRecordsCodesInsteadOfEngineWording(t *testing.T) {
	cases := map[string]struct {
		err  error
		want string
	}{
		"参数错误":       {jsonrpc.InvalidParams("invalid_cwd"), "invalid_cwd"},
		"引擎没在预算内回复":  {&engine.TimeoutError{Method: "session/resources/update", Timeout: 30 * time.Second}, "engine_no_response"},
		"引擎原文认得出来":   {errors.New("Session is busy processing a previous message"), "session_running"},
		"上游拒绝":       {errors.New("API error 429: rate limited"), "upstream_rate_limited"},
		"认不出的原文原样保留": {errors.New("boom"), "boom"},
	}
	for name, item := range cases {
		t.Run(name, func(t *testing.T) {
			if got := errorReason(item.err); got != item.want {
				t.Fatalf("errorReason(%v) = %q, want %q", item.err, got, item.want)
			}
		})
	}
}
