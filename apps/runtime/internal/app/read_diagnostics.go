// [INPUT]: 依赖已验证的访问身份、会话读取参数和应用日志出口。
// [OUTPUT]: 记录阶段、耗时、字节和原始 RPC 错误码；请求标识关联客户端日志。
// [POS]: 会话 HTTP 读取的诊断边界；不记录正文、路径、凭据或错误原文。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/google/uuid"
)

var diagnosticSessionID = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$`)

type sessionReadTrace struct {
	app                     *App
	started, stageStarted   time.Time
	requestID, sessionID    string
	machineID, connectionID string
	method, stage, reason   string
	status, rpcCode         int
	bytes, writtenBytes     int
	completed               bool
}

func (a *App) sessionReadTrace(auth *access.Context, method string, raw json.RawMessage) *sessionReadTrace {
	var params struct {
		SessionID string `json:"sessionId"`
		Meta      struct {
			RequestID string `json:"requestId"`
		} `json:"_meta"`
	}
	_ = json.Unmarshal(raw, &params)
	id, err := uuid.Parse(params.Meta.RequestID)
	if err != nil || len(params.Meta.RequestID) != 36 {
		id = uuid.New()
	}
	if !diagnosticSessionID.MatchString(params.SessionID) {
		params.SessionID = ""
	}
	authority := auth.Authority()
	trace := &sessionReadTrace{app: a, started: time.Now(), requestID: id.String(), sessionID: params.SessionID,
		machineID: authority.MachineID, connectionID: authority.ConnectionID, method: method}
	trace.phase("admission")
	return trace
}

func (t *sessionReadTrace) phase(stage string) {
	if t == nil {
		return
	}
	t.stage, t.stageStarted = stage, time.Now()
	t.emit("stage")
}

func (t *sessionReadTrace) failure(status int, err error) {
	if t == nil {
		return
	}
	t.status, t.reason = status, t.stage+"_failed"
	// 错误响应写出再失败时，保留最初的业务错误码。
	if t.rpcCode == 0 {
		t.rpcCode = jsonrpc.AsError(err).Code
	}
	switch {
	case errors.Is(err, context.DeadlineExceeded):
		t.reason = "timeout"
	case errors.Is(err, context.Canceled):
		t.reason = "cancelled"
	case status == http.StatusTooManyRequests:
		t.reason = "busy"
	case status == http.StatusRequestEntityTooLarge:
		t.reason = "too_large"
	}
}

func (t *sessionReadTrace) finish() {
	if t == nil {
		return
	}
	event := "failed"
	if t.completed {
		event = "complete"
	} else if t.reason == "" {
		t.reason = "interrupted"
	}
	t.emit(event)
}

func (t *sessionReadTrace) emit(event string) {
	data, _ := json.Marshal(map[string]any{
		"requestId": t.requestID, "sessionId": t.sessionID, "machineId": t.machineID, "connectionId": t.connectionID,
		"method": t.method, "event": event, "stage": t.stage, "elapsedMs": time.Since(t.started).Milliseconds(),
		"stageMs": time.Since(t.stageStarted).Milliseconds(), "bytes": t.bytes, "writtenBytes": t.writtenBytes,
		"status": t.status, "rpcCode": t.rpcCode, "reason": t.reason,
	})
	t.app.log("[session-read] " + string(data))
}
