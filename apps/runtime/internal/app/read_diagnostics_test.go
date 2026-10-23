// [INPUT]: 依赖已鉴权 HTTP 读取入口、可控查询和失败写入器。
// [OUTPUT]: 验证跨端标识、阶段、实际字节、失败终态及敏感字段隔离。
// [POS]: 会话读取诊断回归；覆盖无诊断参数的旧客户端和断开的响应。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/google/uuid"
)

func captureSessionReadLogs(t *testing.T, a *App) *[]map[string]any {
	t.Helper()
	entries := []map[string]any{}
	a.opts.Log = func(line string) {
		if !strings.HasPrefix(line, "[session-read] ") {
			return
		}
		if strings.Contains(line, "PRIVATE_") {
			t.Errorf("private content in log: %s", line)
		}
		var entry map[string]any
		if err := json.Unmarshal([]byte(strings.TrimPrefix(line, "[session-read] ")), &entry); err != nil {
			t.Fatal(err)
		}
		entries = append(entries, entry)
	}
	return &entries
}

func TestSessionHTTPReadDiagnosticsCorrelatePhasesAndBytes(t *testing.T) {
	a, auth, _ := remoteAppFixture(t, access.SessionRead)
	entries := captureSessionReadLogs(t, a)
	a.sessionReadRoute("_monkeyai/session/messages", func(context.Context, json.RawMessage) (any, error) {
		return map[string]any{"text": strings.Repeat("PRIVATE_BODY👋", 2000)}, nil
	})
	id := uuid.NewString()
	w := readSessionHTTP(a, auth, `{"method":"_monkeyai/session/messages","params":{"sessionId":"s","_meta":{"requestId":"`+id+`"},"token":"PRIVATE_TOKEN"}}`)
	if w.Code != http.StatusOK {
		t.Fatalf("status: %d", w.Code)
	}
	if len(*entries) != 5 {
		t.Fatalf("unexpected phases: %v", *entries)
	}
	for i, stage := range []string{"admission", "read", "encode", "write", "write"} {
		entry := (*entries)[i]
		if entry["requestId"] != id || entry["sessionId"] != "s" || entry["stage"] != stage || entry["connectionId"] != auth.Authority().ConnectionID {
			t.Fatalf("correlation lost: %v", entry)
		}
	}
	last := (*entries)[len(*entries)-1]
	if last["event"] != "complete" || last["bytes"] != float64(w.Body.Len()) || last["writtenBytes"] != float64(w.Body.Len()) {
		t.Fatalf("incomplete transfer recorded as success: %v", last)
	}
}

func TestSessionHTTPReadDiagnosticsHideInvalidIdentifiersAndRawErrors(t *testing.T) {
	a, auth, _ := remoteAppFixture(t, access.SessionRead)
	entries := captureSessionReadLogs(t, a)
	a.sessionReadRoute("_monkeyai/session/messages", func(context.Context, json.RawMessage) (any, error) {
		return nil, errors.New("PRIVATE_ERROR /PRIVATE_PATH?token=PRIVATE_TOKEN")
	})
	for _, params := range []string{`{}`, `{"sessionId":"/PRIVATE_PATH","_meta":{"requestId":"PRIVATE_TOKEN"}}`} {
		w := readSessionHTTP(a, auth, `{"method":"_monkeyai/session/messages","params":`+params+`}`)
		last := (*entries)[len(*entries)-1]
		if w.Code != http.StatusBadRequest || last["event"] != "failed" || last["reason"] != "read_failed" || last["sessionId"] != "" {
			t.Fatalf("failure missing: %v", last)
		}
		if _, err := uuid.Parse(last["requestId"].(string)); err != nil {
			t.Fatal(err)
		}
	}
}

type failingReadResponse struct {
	*httptest.ResponseRecorder
	err error
}

func (w failingReadResponse) Write(data []byte) (int, error) { return len(data) / 2, w.err }

func TestSessionHTTPReadDiagnosticsRecordShortAndFailedWrites(t *testing.T) {
	for _, failure := range []error{nil, errors.New("PRIVATE_NETWORK_ERROR")} {
		a, auth, _ := remoteAppFixture(t, access.SessionRead)
		entries := captureSessionReadLogs(t, a)
		a.sessionReadRoute("_monkeyai/session/messages", func(context.Context, json.RawMessage) (any, error) { return "body", nil })
		r := httptest.NewRequest(http.MethodPost, "/read/session", strings.NewReader(`{"method":"_monkeyai/session/messages"}`))
		ctx, stop := auth.Attach(r.Context())
		a.sessionReadHTTP(failingReadResponse{httptest.NewRecorder(), failure}, r.WithContext(ctx), auth)
		stop()
		last := (*entries)[len(*entries)-1]
		if last["event"] != "failed" || last["reason"] != "write_failed" || last["writtenBytes"].(float64) >= last["bytes"].(float64) {
			t.Fatalf("write failure lost: %v", last)
		}
	}
}

func TestSessionHTTPReadDiagnosticsRecordFailedErrorResponse(t *testing.T) {
	a, auth, _ := remoteAppFixture(t, access.SessionRead)
	entries := captureSessionReadLogs(t, a)
	a.sessionReadRoute("_monkeyai/session/messages", func(context.Context, json.RawMessage) (any, error) {
		return nil, jsonrpc.ResourceNotFound("s")
	})
	r := httptest.NewRequest(http.MethodPost, "/read/session", strings.NewReader(`{"method":"_monkeyai/session/messages"}`))
	ctx, stop := auth.Attach(r.Context())
	defer stop()
	w := failingReadResponse{httptest.NewRecorder(), errors.New("PRIVATE_WRITE_ERROR")}
	a.sessionReadHTTP(w, r.WithContext(ctx), auth)
	last := (*entries)[len(*entries)-1]
	if last["stage"] != "write" || last["reason"] != "write_failed" || last["status"] != float64(http.StatusBadRequest) || last["rpcCode"] != float64(jsonrpc.CodeResourceNotFound) {
		t.Fatalf("error response write failure lost: %v", last)
	}
	if last["bytes"].(float64) <= 0 || last["writtenBytes"].(float64) <= 0 || last["writtenBytes"].(float64) >= last["bytes"].(float64) {
		t.Fatalf("error response bytes lost: %v", last)
	}
}

func TestSessionHTTPReadDiagnosticsRecordBusyAndCancelled(t *testing.T) {
	a, auth, _ := remoteAppFixture(t, access.SessionRead)
	entries := captureSessionReadLogs(t, a)
	a.sessionReadRoute("_monkeyai/session/messages", func(context.Context, json.RawMessage) (any, error) { return nil, context.Canceled })
	for i := 0; i < cap(a.readSlots); i++ {
		a.readSlots <- struct{}{}
	}
	w := readSessionHTTP(a, auth, `{"method":"_monkeyai/session/messages"}`)
	if w.Code != http.StatusTooManyRequests || (*entries)[len(*entries)-1]["reason"] != "busy" {
		t.Fatalf("busy: %v", *entries)
	}
	for len(a.readSlots) > 0 {
		<-a.readSlots
	}
	readSessionHTTP(a, auth, `{"method":"_monkeyai/session/messages"}`)
	last := (*entries)[len(*entries)-1]
	if last["event"] != "failed" || last["reason"] != "cancelled" {
		t.Fatalf("cancelled: %v", last)
	}
}
