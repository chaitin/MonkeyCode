// [INPUT]: 本机诊断 ACP、真实引擎、临时账号和回环模型服务。
// [OUTPUT]: 验证账号开关覆盖调试模式、实时切换、重启恢复、旧引擎回执，以及新会话首轮的请求与模型回复均可在本机日志中找到。
// [POS]: 本机诊断回归，从设置路由核对引擎和硬盘上的实际结果。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
)

const requestLoggingMethod = "_monkeyai/runtime/request-logging/set"
const getRequestLoggingMethod = "_monkeyai/runtime/request-logging/get"

func checkRequestLogLocation(t *testing.T, wire *remoteTestTransport, id string, enabled bool, path string) {
	t.Helper()
	params := map[string]string{}
	if id != "" {
		params["sessionId"] = id
	}
	reply, _ := fileProjectionRPC(t, wire, getRequestLoggingMethod, params)
	var actual struct {
		Enabled *bool
		Path    string
		Error   string
	}
	if err := json.Unmarshal(reply.Result, &actual); err != nil || actual.Enabled == nil || *actual.Enabled != enabled || actual.Path != path || actual.Error != "" {
		t.Fatalf("request log location for %q: got %s, want enabled=%t path=%q", id, reply.Result, enabled, path)
	}
}

func TestRequestLogLocation(t *testing.T) {
	a, _ := configApp(t, access.SessionRead)
	wire := newRemoteTestTransport()
	conn := a.Connect(t.Context(), wire, true)
	t.Cleanup(conn.Close)
	dir := filepath.Join(a.engine.EngineDir, "logs", "requests")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	longID := strings.Repeat("A", 60)
	files := map[string]string{"Abc": "session-%41bc.log", longID: fmt.Sprintf("hashed-session-%x.log", sha256.Sum256([]byte(longID)))}
	for _, name := range files {
		if err := os.WriteFile(filepath.Join(dir, name), nil, 0600); err != nil {
			t.Fatal(err)
		}
	}
	checkRequestLogLocation(t, wire, "Abc", false, "")
	fileProjectionRPC(t, wire, requestLoggingMethod, map[string]bool{"enabled": true})
	checkRequestLogLocation(t, wire, "", true, "")
	checkRequestLogLocation(t, wire, "abc", true, "")
	for id, name := range files {
		checkRequestLogLocation(t, wire, id, true, filepath.Join(dir, name))
	}
	if reply := wire.call(t, getRequestLoggingMethod, map[string]string{"sessionId": "../a"}); reply.Error == nil {
		t.Fatal("accepted invalid session ID")
	}
}

func TestRequestLoggingLegacyEngine(t *testing.T) {
	a, auth := configApp(t, access.SessionRead, access.ResourcesManage)
	wire := newRemoteTestTransport()
	local := a.Connect(t.Context(), wire, true)
	t.Cleanup(local.Close)
	if state := a.requestLoggingStatus(); state.Enabled || state.Error != "" {
		t.Fatalf("default: %+v", state)
	}
	fileProjectionRPC(t, wire, requestLoggingMethod, map[string]bool{"enabled": true})
	if a.engine.Info() != nil {
		t.Fatal("changing the preference started the engine")
	}
	if err := a.ensureEngine(t.Context()); err != nil {
		t.Fatal(err)
	}
	if state := a.requestLoggingStatus(); !state.Enabled || state.Error == "" {
		t.Fatalf("missing restore failure: %+v", state)
	}
	fileProjectionRPC(t, wire, requestLoggingMethod, map[string]bool{"enabled": false})
	if reply := wire.call(t, requestLoggingMethod, map[string]bool{"enabled": true}); reply.Error == nil {
		t.Fatal("old engine accepted logging")
	}
	if state := a.requestLoggingStatus(); state.Enabled || state.Error != "" {
		t.Fatalf("failed enable changed preference: %+v", state)
	}
	remoteWire := newRemoteTestTransport()
	conn, err := a.ConnectRemote(t.Context(), remoteWire, auth)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(conn.Close)
	if reply := remoteWire.call(t, requestLoggingMethod, map[string]bool{"enabled": true}); reply.Error == nil {
		t.Fatal("remote connection changed local diagnostics")
	}
	if reply := remoteWire.call(t, getRequestLoggingMethod, map[string]string{"sessionId": "a"}); reply.Error == nil {
		t.Fatal("remote connection read local request log location")
	}
}

func TestRequestLoggingWithRealEngine(t *testing.T) {
	bin := os.Getenv("MONKEYAI_TEST_REQUEST_LOGGING_ENGINE")
	if bin == "" {
		t.Skip("requires local engine binary")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	const replyMarker = "reply-only-a63bd8"
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = fmt.Fprintf(w, "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":%q},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n", replyMarker)
	}))
	t.Cleanup(model.Close)
	a, _ := operationAppWithEngine(t, cancelIntegrationCatalog{url: model.URL}, engine.Options{Bin: bin, Args: []string{"--debug"}}, access.SessionRead)
	a.registerRuntimeDiagnostics()
	wire := newRemoteTestTransport()
	conn := a.Connect(ctx, wire, true)
	t.Cleanup(conn.Close)
	stopped := make(chan *engine.TurnStopped, 4)
	a.engine.Handlers().TurnStopped = append(a.engine.Handlers().TurnStopped, func(stop *engine.TurnStopped) { stopped <- stop })
	if err := a.ensureEngine(ctx); err != nil {
		t.Fatal(err)
	}
	create := func() string {
		t.Helper()
		result, err := a.engine.CreateSession(ctx, engine.CreateSessionParams{
			Cwd:            t.TempDir(),
			ResourceConfig: &engine.ResourceConfig{Revision: 1, Rules: []engine.ResourceRef{}, Skills: []engine.ResourceRef{}, Experts: []engine.ResourceRef{}, MCPConfig: engine.MCPConfig{Servers: []engine.MCPServer{}}},
			ModelConfig:    &engine.ModelConfig{Name: "fixture", Type: "openai-chat", Model: "fixture", BaseURL: model.URL, APIKey: "fixture", ContextWindow: 128000, MaxOutput: 1000},
		})
		if err != nil {
			t.Fatal(err)
		}
		return result.SessionID
	}
	send := func(id, message string) []byte {
		t.Helper()
		if err := a.engine.SendMessage(ctx, id, message); err != nil {
			t.Fatal(err)
		}
		select {
		case stop := <-stopped:
			if stop.StopReason == "error" {
				t.Fatalf("model turn failed: %+v", stop)
			}
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
		data, err := os.ReadFile(filepath.Join(a.engine.EngineDir, "logs", "requests", "session-"+id+".log"))
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			t.Fatal(err)
		}
		return data
	}
	toggle := func(enabled bool) {
		t.Helper()
		fileProjectionRPC(t, wire, requestLoggingMethod, map[string]bool{"enabled": enabled})
		reply, _ := fileProjectionRPC(t, wire, "_monkeyai/runtime/status", map[string]any{})
		var status struct{ RequestLogging *requestLoggingStatus }
		if err := json.Unmarshal(reply.Result, &status); err != nil || status.RequestLogging == nil || *status.RequestLogging != (requestLoggingStatus{Enabled: enabled}) {
			t.Fatalf("unexpected diagnostics: %s", reply.Result)
		}
	}
	first := create()
	if len(send(first, "before-enable")) != 0 {
		t.Fatal("default recorded a request")
	}
	logDir := filepath.Join(a.engine.EngineDir, "logs", "requests")
	if err := os.Remove(logDir); err != nil && !errors.Is(err, os.ErrNotExist) {
		t.Fatal(err)
	}
	if err := os.WriteFile(logDir, nil, 0600); err != nil {
		t.Fatal(err)
	}
	if reply := wire.call(t, requestLoggingMethod, map[string]bool{"enabled": true}); reply.Error == nil {
		t.Fatal("unwritable log directory accepted")
	}
	if state := a.requestLoggingStatus(); state.Enabled {
		t.Fatal("failed enable persisted")
	}
	if err := os.Remove(logDir); err != nil {
		t.Fatal(err)
	}
	toggle(true)
	checkRequestLogLocation(t, wire, first, true, "")
	recorded := send(first, "after-enable")
	if !bytes.Contains(recorded, []byte("after-enable")) {
		t.Fatal("existing conversation was not recorded")
	}
	second := create()
	firstTurn := send(second, "second-session")
	if !bytes.Contains(firstTurn, []byte("second-session")) {
		t.Fatal("new conversation was not recorded")
	}
	// A later request can include the previous reply in its conversation history.
	var hasResponse bool
	for _, line := range bytes.Split(firstTurn, []byte("\n")) {
		_, payload, ok := bytes.Cut(line, []byte(" [response] "))
		if ok && bytes.Contains(payload, []byte(replyMarker)) {
			hasResponse = true
			break
		}
	}
	if !hasResponse {
		t.Error("new conversation log is missing the first model response")
	}
	for _, id := range []string{first, second} {
		checkRequestLogLocation(t, wire, id, true, filepath.Join(logDir, "session-"+id+".log"))
	}
	toggle(false)
	checkRequestLogLocation(t, wire, first, false, "")
	if !bytes.Equal(send(first, "after-disable"), recorded) {
		t.Fatal("disabled request changed the log")
	}
	toggle(true)
	fileProjectionRPC(t, wire, "_monkeyai/runtime/restart", map[string]any{})
	if !bytes.Contains(send(create(), "after-restart"), []byte("after-restart")) {
		t.Fatal("engine restart lost request logging")
	}
}
