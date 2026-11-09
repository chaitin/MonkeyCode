// [INPUT]: 正式会话级摘要协议、假管道与并发创建边界。
// [OUTPUT]: 验证回执校验、部分失败回滚、新会话偏好补齐及关闭回收。
// [POS]: 客户端摘要适配回归，不修改或依赖引擎内部实现。
// [PROTOCOL]: 变更时检查 guidelines.md。
package engine

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"
)

func summaryTestEngine(t *testing.T) (*OhMyAgent, *rpc, func() engineRequest) {
	t.Helper()
	e, connection, reader, _ := fakeEngine(t)
	e.info.Capabilities = append(e.info.Capabilities, "session/setToolUseSummaries", "sessionResources")
	return e, connection, func() engineRequest { return readEngineRequest(t, reader) }
}

func summaryTestReply(connection *rpc, req engineRequest, result string) {
	connection.handleLine([]byte(fmt.Sprintf(`{"jsonrpc":"2.0","id":%d,"result":%s}`, req.ID, result)))
}

func checkSummaryRequest(t *testing.T, req engineRequest, id string, enabled bool) {
	t.Helper()
	var params struct {
		ID      string `json:"session_id"`
		Enabled *bool  `json:"enabled"`
	}
	if err := json.Unmarshal(req.Params, &params); err != nil || req.Method != "session/setToolUseSummaries" || params.ID != id || params.Enabled == nil || *params.Enabled != enabled {
		t.Fatalf("wrong live preference request: %+v", req)
	}
}

func TestToolSummariesLivePreferenceRequiresConfirmedEngineState(t *testing.T) {
	for _, tc := range []struct {
		response string
		valid    bool
	}{
		{`{"enabled":false}`, true}, {`{}`, false}, {`{"enabled":true}`, false}, {`{"enabled":"false"}`, false},
	} {
		t.Run(tc.response, func(t *testing.T) {
			e, connection, read := summaryTestEngine(t)
			e.summarySessions(connection)
			e.toolSummarySessions["session"] = true
			result := make(chan error, 1)
			go func() { result <- e.SetToolSummaries(context.Background(), false) }()
			req := read()
			checkSummaryRequest(t, req, "session", false)
			summaryTestReply(connection, req, tc.response)
			if !tc.valid {
				req = read()
				checkSummaryRequest(t, req, "session", true)
				summaryTestReply(connection, req, `{"enabled":true}`)
			}
			if err := <-result; (err == nil) != tc.valid {
				t.Fatalf("result = %v, valid = %v", err, tc.valid)
			}
		})
	}
	e, _, _, _ := fakeEngine(t)
	if err := e.SetToolSummaries(context.Background(), false); err == nil {
		t.Fatal("unsupported engine silently accepted live preference")
	}
	if err := (&OhMyAgent{}).SetToolSummaries(context.Background(), false); err != nil {
		t.Fatalf("inactive engine blocked configuration: %v", err)
	}
}

func TestToolSummariesLivePreferenceRollsBackPartialFanout(t *testing.T) {
	e, connection, read := summaryTestEngine(t)
	e.summarySessions(connection)
	e.toolSummarySessions["a"], e.toolSummarySessions["b"] = true, true
	result := make(chan error, 1)
	go func() { result <- e.SetToolSummaries(context.Background(), false) }()
	for _, step := range []struct {
		id      string
		enabled bool
		reply   string
	}{
		{"a", false, `{"enabled":false}`},
		{"b", false, `{}`},
		{"b", true, `{"enabled":true}`},
		{"a", true, `{"enabled":true}`},
	} {
		req := read()
		checkSummaryRequest(t, req, step.id, step.enabled)
		summaryTestReply(connection, req, step.reply)
	}
	if err := <-result; err == nil {
		t.Fatal("partial update was accepted")
	}
	if !e.toolSummarySessions["a"] || !e.toolSummarySessions["b"] || e.toolSummaryOverride != nil {
		t.Fatal("partial update changed the accepted preference")
	}
}

func TestToolSummariesLivePreferenceCoversConcurrentAndFutureCreation(t *testing.T) {
	e, connection, read := summaryTestEngine(t)
	enabled := true
	created := make(chan error, 1)
	go func() {
		_, err := e.CreateSession(context.Background(), CreateSessionParams{ToolUseSummaries: &enabled})
		created <- err
	}()
	req := read()
	if req.Method != "session/create" {
		t.Fatal(req.Method)
	}
	if err := e.SetToolSummaries(context.Background(), false); err != nil {
		t.Fatal(err)
	}
	summaryTestReply(connection, req, `{"session_id":"a","tool_use_summaries":true}`)
	req = read()
	checkSummaryRequest(t, req, "a", false)
	summaryTestReply(connection, req, `{"enabled":false}`)
	if err := <-created; err != nil {
		t.Fatal(err)
	}
	go func() {
		_, err := e.CreateSession(context.Background(), CreateSessionParams{Resume: "b", ToolUseSummaries: &enabled})
		created <- err
	}()
	req = read()
	var params map[string]any
	if err := json.Unmarshal(req.Params, &params); err != nil {
		t.Fatal(err)
	}
	if req.Method != "session/create" || params["tool_use_summaries"] != false || params["resume"] != "b" {
		t.Fatalf("stale preference reached new session: %+v", req)
	}
	if _, exists := params["tool_progress_summaries"]; exists {
		t.Fatal("obsolete progress flag was sent")
	}
	summaryTestReply(connection, req, `{"session_id":"b","tool_use_summaries":false}`)
	if err := <-created; err != nil {
		t.Fatal(err)
	}
	go func() { created <- e.SetToolSummaries(context.Background(), true) }()
	for _, id := range []string{"a", "b"} {
		req = read()
		checkSummaryRequest(t, req, id, true)
		summaryTestReply(connection, req, `{"enabled":true}`)
	}
	if err := <-created; err != nil {
		t.Fatal(err)
	}
	go func() { created <- e.DestroySession(context.Background(), "a") }()
	req = read()
	if req.Method != "session/destroy" {
		t.Fatal(req.Method)
	}
	summaryTestReply(connection, req, `{}`)
	if err := <-created; err != nil {
		t.Fatal(err)
	}
	if _, exists := e.toolSummarySessions["a"]; exists {
		t.Fatal("destroyed session remains in summary fanout")
	}
}
