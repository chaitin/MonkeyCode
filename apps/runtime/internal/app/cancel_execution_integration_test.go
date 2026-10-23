// [INPUT]: 依赖显式指定的真实引擎、签名远程 ACP、HTTP 历史入口和本地模型等待服务。
// [OUTPUT]: 验证执行标识到达远程端、重连后可停止和查询原回执，旧标识不影响下一轮。
// [POS]: 按轮次取消的产品接入回归；不连接正式中转或调用付费模型。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/models"
	"github.com/chaitin/MonkeyAI/runtime/internal/operation"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
)

type cancelIntegrationCatalog struct {
	operationCatalog
	url string
}

func (c cancelIntegrationCatalog) Gateway() *models.Gateway {
	return &models.Gateway{BaseURL: c.url}
}

func (c cancelIntegrationCatalog) Models() []models.AgentModel {
	return []models.AgentModel{{ID: "fixture", Model: "fixture", Protocol: models.ChatProtocols[0], ContextWindowTokens: 128_000, MaxOutputTokens: 1000}}
}

func TestRemoteCancelWithRealEngine(t *testing.T) {
	bin := os.Getenv("MONKEYAI_TEST_CANCEL_ENGINE")
	if bin == "" {
		t.Skip("set MONKEYAI_TEST_CANCEL_ENGINE to test remote cancellation with the real engine")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	started, stopped := make(chan struct{}, 2), make(chan struct{}, 2)
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			Stream bool              `json:"stream"`
			Tools  []json.RawMessage `json:"tools"`
		}
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		// 标题请求立即结束；只用真实前台模型请求核对取消传播。
		if !request.Stream {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"cancel test"}}]}`))
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		if len(request.Tools) == 0 {
			_, _ = w.Write([]byte("data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"cancel test\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n"))
			return
		}
		_, _ = w.Write([]byte(": waiting\n\n"))
		w.(http.Flusher).Flush()
		started <- struct{}{}
		select {
		case <-r.Context().Done():
			stopped <- struct{}{}
		case <-ctx.Done():
		}
	}))
	t.Cleanup(model.Close)
	a, auth := operationAppWithEngine(t, cancelIntegrationCatalog{url: model.URL}, engine.Options{Bin: bin}, access.SessionRead, access.SessionControl)
	a.registerSessionReads()
	var notifications []jsonrpc.Message
	call := func(wire *remoteTestTransport, method string, params any) jsonrpc.Message {
		t.Helper()
		result, notices := fileProjectionRPC(t, wire, method, params)
		notifications = append(notifications, notices...)
		return result
	}
	open := func() *remoteTestTransport {
		t.Helper()
		wire := newRemoteTestTransport()
		wire.out = make(chan []byte, 256)
		conn, err := a.ConnectRemote(ctx, wire, auth)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(conn.Close)
		call(wire, "initialize", map[string]any{"protocolVersion": 1, "clientCapabilities": map[string]any{"_meta": map[string]any{"messageSnapshots": true, "historyHTTP": true, "queueHTTP": true, "stateHTTP": true}}})
		return wire
	}
	wire := open()
	created := call(wire, "session/new", map[string]any{"cwd": "", "_meta": map[string]any{"operationId": uuid.NewString(), "model": "fixture"}})
	var session struct {
		ID string `json:"sessionId"`
	}
	if err := json.Unmarshal(created.Result, &session); err != nil || session.ID == "" {
		t.Fatalf("session creation: %s %v", created.Result, err)
	}
	if !a.engine.Info().Has("cancelExecution") {
		t.Fatal("execution device engine does not support cancelExecution")
	}
	t.Logf("execution device engine: %s", a.engine.Info().Version)
	readHistory := func() *store.SessionInfo {
		t.Helper()
		body, _ := json.Marshal(map[string]any{"method": "_monkeyai/session/messages", "params": map[string]any{"sessionId": session.ID}})
		response := readSessionHTTP(a, auth, string(body))
		var result struct {
			Result store.HistoryPage `json:"result"`
		}
		if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &result) != nil || result.Result.Session == nil {
			t.Fatalf("remote history: %d %s", response.Code, response.Body)
		}
		return result.Result.Session
	}
	wait := func(signal <-chan struct{}, description string) {
		t.Helper()
		select {
		case <-signal:
		case <-ctx.Done():
			info, _ := a.store.Get(session.ID)
			queue, _ := a.store.Queue(session.ID)
			t.Fatalf("waiting for %s: %v; session=%+v; queue=%+v", description, ctx.Err(), info, queue)
		}
	}
	var previous string
	for round := 0; round < 2; round++ {
		notifications = nil
		input := queueInput(session.ID, "add", uuid.NewString(), uuid.NewString())
		input["text"], input["sendIfIdle"] = "wait until I stop this execution", true
		call(wire, "_monkeyai/session/queue", input)
		wait(started, "foreground model request")
		call(wire, "_monkeyai/session/queue", map[string]any{"sessionId": session.ID, "action": "get"})
		var executionID string
		for _, notice := range notifications {
			var state struct {
				SessionID string `json:"sessionId"`
				State     struct {
					ExecutionID string `json:"executionId"`
				} `json:"state"`
			}
			if notice.Method == "_monkeyai/session/state" && json.Unmarshal(notice.Params, &state) == nil && state.SessionID == session.ID && state.State.ExecutionID != "" {
				executionID = state.State.ExecutionID
			}
		}
		if _, err := uuid.Parse(executionID); err != nil || executionID == previous {
			t.Fatalf("remote execution identity missing or reused: %q", executionID)
		}
		// 关闭发送端后，从新控制连接和 HTTP 快照恢复同一执行。
		_ = wire.Close()
		wire = open()
		info := readHistory()
		if info.ExecutionID != executionID || info.Status != "running" {
			t.Fatalf("reconnected execution: %+v", info)
		}
		cancelExecution := func(id, operationID string) jsonrpc.Message {
			return call(wire, "session/cancel", map[string]any{"sessionId": session.ID, "_meta": map[string]any{"operationId": operationID, "executionId": id}})
		}
		if previous != "" {
			stale := cancelExecution(previous, uuid.NewString())
			var result engine.CancelExecutionResult
			if json.Unmarshal(stale.Result, &result) != nil || result.Matched || result.Stopped || result.ExecutionID != previous {
				t.Fatalf("stale cancellation affected next execution: %s", stale.Result)
			}
			select {
			case <-stopped:
				t.Fatal("old execution cancellation stopped the new model request")
			default:
			}
		}
		operationID := uuid.NewString()
		cancelled := cancelExecution(executionID, operationID)
		var result engine.CancelExecutionResult
		if json.Unmarshal(cancelled.Result, &result) != nil || !result.Matched || !result.Stopped || result.ExecutionID != executionID {
			t.Fatalf("remote cancellation: %s", cancelled.Result)
		}
		wait(stopped, "model request cancellation")
		waitQueueCondition(t, func() bool { info := readHistory(); return info.Status == "interrupted" && info.ExecutionID == "" })
		_ = wire.Close()
		wire = open()
		query := call(wire, "_monkeyai/operations/get", map[string]any{"operationId": operationID})
		var record operation.Record
		if json.Unmarshal(query.Result, &record) != nil || record.State != operation.Completed || record.SessionID != session.ID || record.OperationID != operationID {
			t.Fatalf("reconnected cancellation receipt: %s", query.Result)
		}
		if repeated := cancelExecution(executionID, operationID); string(repeated.Result) != string(cancelled.Result) {
			t.Fatalf("cancellation retry lost original receipt: %s", repeated.Result)
		}
		previous = executionID
	}
}
