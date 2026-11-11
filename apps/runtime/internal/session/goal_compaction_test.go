// [INPUT]: 依赖真实目标控制入口、压缩事件、持久存储与隔离的 stdio 引擎替身。
// [OUTPUT]: 验证自动压缩结束后可创建并保存目标，真实运行或输入提交期间仍拒绝创建。
// [POS]: 目标创建忙碌判断的回归，不调用模型服务。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
)

func goalCompactionFixture(t *testing.T) (*Manager, *LiveSession) {
	t.Helper()
	binary, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	m, _ := resourcesManagerWithEngine(t, &connectorSource{}, creationCatalog{}, engine.Options{
		Bin: binary, Args: []string{"-test.run=^TestGoalCompactionEngineProcess$", "--"},
		Env: map[string]string{"MONKEYAI_TEST_GOAL_COMPACTION_ENGINE": "1"},
	})
	s := storedSession(t, m, nil)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := m.ensureActive(ctx, s); err != nil {
		t.Fatal(err)
	}
	return m, s
}

func TestGoalCreateAfterAutomaticCompaction(t *testing.T) {
	for _, status := range []string{"", "skipped", "failed", "interrupted"} {
		name := status
		if name == "" {
			name = "completed"
		}
		t.Run(name, func(t *testing.T) {
			m, s := goalCompactionFixture(t)
			m.onEngineEvent(&engine.Event{SessionID: s.stored.ID, Type: "compaction", Data: map[string]any{
				"kind": "auto", "status": status, "tokens_saved": float64(123),
			}})
			m.mu.Lock()
			outcome, idle := s.compaction, s.stored.Status == "idle"
			m.mu.Unlock()
			if outcome == nil || !idle {
				t.Fatal("压缩结束后应保留结果，且会话保持空闲")
			}
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			result, err := m.Goal(ctx, GoalRequest{
				SessionID: s.stored.ID, RequestID: "create-after-compaction", Action: "create", Objective: "完成当前目标",
			}, nil)
			if err != nil {
				t.Fatalf("压缩已结束，创建目标不应被阻止: %v", err)
			}
			info, err := m.deps.Store.Get(s.stored.ID)
			if err != nil || result == nil || string(info.Goal) != string(result.Goal) {
				t.Fatalf("目标未正确持久化: result=%+v error=%v", result, err)
			}
			var goal struct {
				Objective string `json:"objective"`
			}
			if err := json.Unmarshal(result.Goal, &goal); err != nil || goal.Objective != "完成当前目标" {
				t.Fatalf("目标内容丢失: %s %v", result.Goal, err)
			}
		})
	}
}

func TestGoalCreateStillRejectsBusySession(t *testing.T) {
	for _, state := range []string{"running", "submitting"} {
		t.Run(state, func(t *testing.T) {
			m, s := goalCompactionFixture(t)
			m.mu.Lock()
			if state == "running" {
				s.stored.Status = "running"
			} else {
				s.submission = &submission{}
			}
			m.mu.Unlock()
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			result, err := m.Goal(ctx, GoalRequest{
				SessionID: s.stored.ID, RequestID: "create-while-busy", Action: "create", Objective: "完成当前目标",
			}, nil)
			var rpcErr *jsonrpc.Error
			if result != nil || !errors.As(err, &rpcErr) {
				t.Fatalf("会话忙碌时应拒绝创建目标: result=%+v error=%v", result, err)
			}
			data, _ := rpcErr.Data.(map[string]any)
			if data["reason"] != "session_busy" {
				t.Fatalf("忙碌错误原因不正确: %+v", rpcErr)
			}
			m.mu.Lock()
			s.submission = nil
			s.stored.Status = "idle"
			m.mu.Unlock()
		})
	}
}

func TestGoalCompactionEngineProcess(t *testing.T) {
	if os.Getenv("MONKEYAI_TEST_GOAL_COMPACTION_ENGINE") == "" {
		return
	}
	encoder := json.NewEncoder(os.Stdout)
	_ = encoder.Encode(map[string]any{"jsonrpc": "2.0", "method": "system/ready", "params": map[string]any{
		"capabilities": []string{"sessionResources", "goalMode"},
	}})
	decoder := json.NewDecoder(os.Stdin)
	for {
		var request struct {
			ID     json.RawMessage `json:"id"`
			Method string          `json:"method"`
			Params struct {
				SessionID string `json:"session_id"`
				Resume    string `json:"resume"`
				Objective string `json:"objective"`
			} `json:"params"`
		}
		if decoder.Decode(&request) != nil {
			break
		}
		if len(request.ID) == 0 {
			continue
		}
		result := map[string]any{}
		switch request.Method {
		case "session/create":
			result["session_id"] = request.Params.Resume
			result["resumed"] = true
			result["goal_mode_available"] = true
		case "goal/set":
			result["goal"] = map[string]any{
				"goal_id": "goal-after-compaction", "state_version": 1,
				"objective": request.Params.Objective, "status": "active", "is_current": true,
			}
		}
		_ = encoder.Encode(map[string]any{"jsonrpc": "2.0", "id": request.ID, "result": result})
	}
	os.Exit(0)
}
