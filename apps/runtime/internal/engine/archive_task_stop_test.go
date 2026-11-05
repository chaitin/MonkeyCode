// [INPUT]: 依赖假 stdio 管道和归档后台任务的停止适配器。
// [OUTPUT]: 验证归档清理只更新宿主，不请求单任务停止确认。
// [POS]: 归档与用户手动停止行为的边界回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package engine

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"
)

func TestArchiveTaskCancellationIsHostOnly(t *testing.T) {
	for _, agent := range []bool{false, true} {
		t.Run(fmt.Sprintf("agent=%v", agent), func(t *testing.T) {
			engine, connection, requests, _ := fakeEngine(t)
			engine.info.Capabilities = []string{"taskControl", "subagentControl"}
			result := make(chan error, 1)
			go func() {
				taskID, agentID := "task-1", ""
				if agent {
					taskID, agentID = "", "agent-1"
				}
				stopped, err := engine.CancelTaskForArchive(context.Background(), "parent", taskID, agentID)
				if err == nil && !stopped {
					err = fmt.Errorf("archive cancellation did not report stopped")
				}
				result <- err
			}()
			request := readEngineRequest(t, requests)
			connection.handleLine([]byte(fmt.Sprintf("{\"jsonrpc\":\"2.0\",\"id\":%d,\"result\":{\"stopped\":true}}", request.ID)))
			if err := <-result; err != nil {
				t.Fatal(err)
			}
			method, key, id := "task/cancel", "task_id", "task-1"
			if agent {
				method, key, id = "subagent/cancel", "agent_id", "agent-1"
			}
			var params map[string]any
			if err := json.Unmarshal(request.Params, &params); err != nil {
				t.Fatal(err)
			}
			if request.Method != method || params["session_id"] != "parent" || params[key] != id || params["host_only"] != true || params["suppress_continuation"] != nil {
				t.Fatalf("archive cancellation must not request model acknowledgment: %s %s", request.Method, request.Params)
			}
		})
	}
}
