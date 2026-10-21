// [INPUT]: 依赖真实引擎适配器、可控 stdio 管道和取消回执。
// [OUTPUT]: 验证取消允许引擎完成有界等待、调用方仍可中断，并拒绝错目标或不完整的条件取消回执。
// [POS]: 取消协议边界回归；不依赖真实引擎进程。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package engine

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"
)

const cancelTestExecutionID = "8f2bb0b1-2d8b-44a7-a471-44d98edbec38"

func TestCancelExecutionValidatesReceipt(t *testing.T) {
	for _, tc := range []struct {
		name, fields     string
		valid            bool
		matched, stopped bool
	}{
		{"stopped", `"matched":true,"stopped":true`, true, true, true},
		{"still stopping", `"matched":true,"stopped":false`, true, true, false},
		{"unmatched", `"matched":false,"stopped":false`, true, false, false},
		{"missing matched", `"stopped":true`, false, false, false},
		{"null matched", `"matched":null,"stopped":false`, false, false, false},
		{"missing stopped", `"matched":true`, false, false, false},
		{"null stopped", `"matched":true,"stopped":null`, false, false, false},
		{"wrong stopped type", `"matched":true,"stopped":"false"`, false, false, false},
		{"stopped without matching", `"matched":false,"stopped":true`, false, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			engine, connection, requests, _ := fakeEngine(t)
			engine.info.Capabilities = []string{"cancelExecution"}
			type outcome struct {
				result *CancelExecutionResult
				err    error
			}
			finished := make(chan outcome, 1)
			go func() {
				result, err := engine.CancelExecution(t.Context(), "session", cancelTestExecutionID)
				finished <- outcome{result, err}
			}()
			request := readEngineRequest(t, requests)
			connection.handleLine([]byte(fmt.Sprintf(`{"jsonrpc":"2.0","id":%d,"result":{"execution_id":%q,%s}}`, request.ID, cancelTestExecutionID, tc.fields)))
			got := <-finished
			if !tc.valid {
				if got.err == nil || got.err.Error() != "invalid_cancel_result" || got.result != nil {
					t.Fatalf("invalid receipt accepted: result=%+v, err=%v", got.result, got.err)
				}
				return
			}
			want := CancelExecutionResult{ExecutionID: cancelTestExecutionID, Matched: tc.matched, Stopped: tc.stopped}
			if got.err != nil || got.result == nil || *got.result != want {
				t.Fatalf("result=%+v, err=%v; want %+v", got.result, got.err, want)
			}
		})
	}
}

func TestCancelExecutionRejectsAnotherExecution(t *testing.T) {
	engine, connection, requests, _ := fakeEngine(t)
	engine.info.Capabilities = []string{"cancelExecution"}
	finished := make(chan error, 1)
	go func() {
		_, err := engine.CancelExecution(t.Context(), "session", cancelTestExecutionID)
		finished <- err
	}()
	request := readEngineRequest(t, requests)
	connection.handleLine([]byte(fmt.Sprintf(`{"jsonrpc":"2.0","id":%d,"result":{"execution_id":"a2408da3-1a37-4b6f-a162-99f3bf9c7f00","matched":true,"stopped":true}}`, request.ID)))
	if err := <-finished; err == nil || err.Error() != "invalid_cancel_result" {
		t.Fatalf("another execution's receipt accepted: %v", err)
	}
}

func TestCancellationWaitsForEngineGraceAndHonorsContext(t *testing.T) {
	for _, conditional := range []bool{false, true} {
		for _, cancelCaller := range []bool{false, true} {
			t.Run(fmt.Sprintf("conditional=%t/cancelCaller=%t", conditional, cancelCaller), func(t *testing.T) {
				t.Parallel()
				engine, connection, requests, _ := fakeEngine(t)
				engine.info.Capabilities = []string{"cancelExecution"}
				ctx, cancel := context.WithCancel(t.Context())
				defer cancel()
				finished := make(chan error, 1)
				go func() {
					var stopped bool
					var err error
					if conditional {
						var result *CancelExecutionResult
						result, err = engine.CancelExecution(ctx, "session", cancelTestExecutionID)
						stopped = result != nil && result.Stopped
					} else {
						stopped, err = engine.Cancel(ctx, "session")
					}
					if err == nil && stopped {
						err = errors.New("still-stopping receipt reported as stopped")
					}
					finished <- err
				}()
				request := readEngineRequest(t, requests)
				if cancelCaller {
					cancel()
					select {
					case err := <-finished:
						if !errors.Is(err, context.Canceled) {
							t.Fatalf("caller cancellation returned %v", err)
						}
					case <-time.After(time.Second):
						t.Fatal("caller cancellation waited for the engine")
					}
					return
				}
				// 引擎默认等 5 秒收尾；再为回复投递留出少量时间。
				time.Sleep(5100 * time.Millisecond)
				connection.handleLine([]byte(fmt.Sprintf(`{"jsonrpc":"2.0","id":%d,"result":{"execution_id":%q,"matched":true,"stopped":false}}`, request.ID, cancelTestExecutionID)))
				if err := <-finished; err != nil {
					t.Fatalf("engine receipt after its 5s grace was lost: %v", err)
				}
			})
		}
	}
}
