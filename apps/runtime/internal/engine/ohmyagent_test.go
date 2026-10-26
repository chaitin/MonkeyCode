/**
 * [INPUT]: 依赖 rpc 的收发路径、显式同步的假管道与引擎适配器的调用边界。
 * [OUTPUT]: 验证新建与恢复不覆盖引擎工具模式、预分配预算宽于 quickTimeout、超时后迟到的预分配被删除、手动停止任务不触发模型续跑、审批与提问撤回时清理请求索引，以及确认失效不冒充用户取消。
 * [POS]: 引擎适配器回归；不依赖真实引擎进程。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package engine

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
)

type engineRequest struct {
	ID     int64           `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
}

// readEngineRequest 读 runtime 写给引擎的一行；读不到就判失败，测试不会挂住。
func readEngineRequest(t *testing.T, reader *bufio.Reader) engineRequest {
	t.Helper()
	lines := make(chan string, 1)
	go func() {
		line, err := reader.ReadString('\n')
		if err == nil {
			lines <- line
		}
		close(lines)
	}()
	select {
	case line, ok := <-lines:
		if !ok {
			t.Fatal("the runtime stopped writing to the engine without sending a request")
		}
		var request engineRequest
		if err := json.Unmarshal([]byte(strings.TrimSpace(line)), &request); err != nil {
			t.Fatalf("engine request %q is not JSON: %v", line, err)
		}
		return request
	case <-time.After(2 * time.Second):
		t.Fatal("the runtime did not write the expected request within 2s")
		return engineRequest{}
	}
}

// fakeEngine 是一条只有管道、没有进程的引擎连接：写出来的请求由测试读，回复由测试喂给 handleLine，
// stderr 收集引擎适配器写进运行日志的诊断行。
func fakeEngine(t *testing.T) (*OhMyAgent, *rpc, *bufio.Reader, chan string) {
	t.Helper()
	requests, hostSide, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		hostSide.Close()
		requests.Close()
	})
	diagnostics := make(chan string, 8)
	connection := &rpc{
		stdin:          hostSide,
		pending:        map[int64]*pending{},
		exited:         make(chan struct{}),
		onExchange:     func(Exchange) {},
		onNotification: func(string, json.RawMessage, json.RawMessage) {},
		onStderr:       func(line string) { diagnostics <- line },
		onExit:         func(int) {},
	}
	engine := &OhMyAgent{rpc: connection, info: &Info{Capabilities: []string{"session/generate_id", "sessionDelete"}}, interactions: map[string]string{}, snapshots: map[string]*ResourceSnapshot{}, abandonedCreates: map[string]chan struct{}{}}
	return engine, connection, bufio.NewReader(requests), diagnostics
}

func TestCreateSessionLeavesToolModeToEngine(t *testing.T) {
	for _, resume := range []string{"", "existing"} {
		t.Run("resume="+resume, func(t *testing.T) {
			engine, connection, requests, _ := fakeEngine(t)
			engine.info.Capabilities = append(engine.info.Capabilities, "sessionResources")
			results := make(chan error, 1)
			go func() {
				_, err := engine.CreateSession(context.Background(), CreateSessionParams{Resume: resume})
				results <- err
			}()
			request := readEngineRequest(t, requests)
			var params map[string]any
			if err := json.Unmarshal(request.Params, &params); err != nil {
				t.Fatal(err)
			}
			if request.Method != "session/create" {
				t.Fatalf("unexpected method: %s", request.Method)
			}
			if _, exists := params["tool_mode"]; exists {
				t.Errorf("host must not override the engine default or restored tool mode: %s", request.Params)
			}
			if resume != "" && params["resume"] != resume {
				t.Errorf("missing resume: %s", request.Params)
			}
			connection.handleLine([]byte(fmt.Sprintf(`{"jsonrpc":"2.0","id":%d,"result":{"session_id":"session"}}`, request.ID)))
			if err := <-results; err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestCancelledInteractionRemovesRequestIndex(t *testing.T) {
	for _, kind := range []string{"permission", "question"} {
		t.Run(kind, func(t *testing.T) {
			engine := &OhMyAgent{interactions: map[string]string{}}
			engine.dispatch(kind+"/request", json.RawMessage(`{"request_id":"cancelled","session_id":"s"}`))
			engine.dispatch(kind+"/request", json.RawMessage(`{"request_id":"waiting","session_id":"other"}`))
			if engine.interactions["cancelled"] != "s" {
				t.Fatal("the pending request must be indexed before cancellation")
			}
			calls := 0
			engine.handlers.RequestCancelled = append(engine.handlers.RequestCancelled, func(event RequestCancelled) {
				calls++
				if _, exists := engine.interactions["cancelled"]; exists {
					t.Error("the cancelled request must be removed before notifying handlers")
				}
				if event.RequestID != "cancelled" || event.SessionID != "s" || event.Reason != "cancelled" {
					t.Errorf("unexpected cancellation event: %+v", event)
				}
			})
			engine.dispatch(kind+"/cancelled", json.RawMessage(`{"request_id":"cancelled","session_id":"s","reason":"cancelled"}`))
			if calls != 1 || len(engine.interactions) != 1 || engine.interactions["waiting"] != "other" {
				t.Fatalf("cancellation must preserve unrelated requests: calls=%d, interactions=%v", calls, engine.interactions)
			}
		})
	}
}

func TestQuestionInvalidationReachesEngineWithoutCancellationOrAnswers(t *testing.T) {
	engine, connection, requests, _ := fakeEngine(t)
	engine.interactions["question"] = "session"
	result := make(chan error, 1)
	go func() { result <- engine.RespondQuestion(context.Background(), "question", nil, false, true) }()
	request := readEngineRequest(t, requests)
	var params map[string]any
	if err := json.Unmarshal(request.Params, &params); err != nil {
		t.Fatal(err)
	}
	if request.Method != "question/respond" || params["request_id"] != "question" || params["invalidated"] != true || params["cancelled"] != nil || params["answers"] != nil {
		t.Fatalf("wrong invalidation: %s %s", request.Method, request.Params)
	}
	connection.handleLine([]byte(fmt.Sprintf(`{"jsonrpc":"2.0","id":%d,"result":{"status":"ok"}}`, request.ID)))
	if err := <-result; err != nil {
		t.Fatal(err)
	}
}

func TestManualTaskCancellationSuppressesContinuation(t *testing.T) {
	for _, tc := range []struct {
		method string
		idKey  string
		cancel func(*OhMyAgent, context.Context, string, string) (bool, error)
	}{
		{"task/cancel", "task_id", (*OhMyAgent).CancelTask},
		{"subagent/cancel", "agent_id", (*OhMyAgent).CancelSubagent},
	} {
		t.Run(tc.method, func(t *testing.T) {
			engine, connection, requests, _ := fakeEngine(t)
			engine.info.Capabilities = []string{"taskControl", "subagentControl"}
			results := make(chan error, 1)
			go func() {
				stopped, err := tc.cancel(engine, context.Background(), "parent", "task-1")
				if err == nil && !stopped {
					err = errors.New("cancel did not report stopped")
				}
				results <- err
			}()
			request := readEngineRequest(t, requests)
			connection.handleLine([]byte(fmt.Sprintf(`{"jsonrpc":"2.0","id":%d,"result":{"stopped":true}}`, request.ID)))
			if err := <-results; err != nil {
				t.Fatal(err)
			}
			if request.Method != tc.method {
				t.Fatalf("method = %q, want %q", request.Method, tc.method)
			}
			var params map[string]any
			if err := json.Unmarshal(request.Params, &params); err != nil {
				t.Fatal(err)
			}
			if params["session_id"] != "parent" || params[tc.idKey] != "task-1" || params["suppress_continuation"] != true {
				t.Fatalf("manual cancellation must suppress model continuation: %s", request.Params)
			}
		})
	}
}

func TestPrepareSessionOutlivesQuickTimeout(t *testing.T) {
	// 预分配排在别的会话事件流后面是常态；它不能跟销毁、切模式共用 5 秒的界面预算
	if prepareSessionTimeout <= quickTimeout {
		t.Fatalf("预分配预算 %v 不比 quickTimeout %v 宽", prepareSessionTimeout, quickTimeout)
	}
}

// 引擎在预算内没回复、之后又把预分配建好了：没人认领的空目录必须由迟到的回复触发回收；
// 同时确认界面拿的是原因码，引擎原文走运行日志（不然这次又只能靠用户复述屏幕上的英文）。
func TestPrepareSessionDeletesThePreallocationThatAnswersLate(t *testing.T) {
	engine, connection, requests, diagnostics := fakeEngine(t)
	engine.prepareTimeout = 50 * time.Millisecond
	logs := make(chan string, 8)
	engine.handlers.Log = append(engine.handlers.Log, func(line string) { logs <- line })

	results := make(chan error, 1)
	go func() {
		_, err := engine.PrepareSession(context.Background())
		results <- err
	}()
	preparation := readEngineRequest(t, requests)
	if preparation.Method != "session/generate_id" {
		t.Fatalf("first request = %s", preparation.Method)
	}
	err := <-results
	var timeoutErr *TimeoutError
	if !errors.As(err, &timeoutErr) || timeoutErr.Method != "session/generate_id" || timeoutErr.Timeout != 50*time.Millisecond {
		t.Fatalf("PrepareSession returned %v", err)
	}
	// 引擎原文只进运行日志；界面从 jsonrpc 拿到的是一句原因码
	select {
	case line := <-diagnostics:
		if line != "engine did not answer session/generate_id within 50ms" {
			t.Fatalf("diagnostic line = %q", line)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("the runtime did not log the engine wording")
	}
	reasoned := jsonrpc.AsError(err)
	if reasoned.Message != "Internal error" || reasoned.Data.(map[string]any)["reason"] != "engine_no_response" {
		t.Fatalf("the client would see %#v", reasoned)
	}

	// 迟到的成功回复：runtime 已经放弃等待，它只认得这个 ID
	const prepared = "3f6f2f1e-9d0a-4a24-8b0c-0e6f1f4b0a11"
	connection.handleLine([]byte(fmt.Sprintf(`{"jsonrpc":"2.0","id":%d,"result":{"session_id":%q}}`, preparation.ID, prepared)))
	deletion := readEngineRequest(t, requests)
	if deletion.Method != "session/delete" {
		t.Fatalf("stray preallocation was not deleted; the runtime sent %s", deletion.Method)
	}
	var params struct {
		SessionID string `json:"session_id"`
	}
	if err := json.Unmarshal(deletion.Params, &params); err != nil {
		t.Fatal(err)
	}
	if params.SessionID != prepared {
		t.Fatalf("deleted %q instead of the preallocation %q", params.SessionID, prepared)
	}
	select {
	case line := <-logs:
		if !strings.Contains(line, prepared) {
			t.Fatalf("log %q does not mention the stray preallocation", line)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("the runtime did not log the deleted preallocation")
	}
	connection.handleLine([]byte(fmt.Sprintf(`{"jsonrpc":"2.0","id":%d,"result":{"status":"ok"}}`, deletion.ID)))
}
