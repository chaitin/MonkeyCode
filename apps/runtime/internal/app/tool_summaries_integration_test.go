// [INPUT]: 真实设置路由、当前平台引擎及本机模型协议替身。
// [OUTPUT]: 验证已有会话运行中关闭和开启两类摘要，统计真实模型请求，并核对工具仍执行。
// [POS]: 摘要实时开关跨进程回归，不调用外部模型。
// [PROTOCOL]: 变更时检查 guidelines.md。
package app

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
)

type summaryIntegrationRound struct {
	enabled          bool
	started, release chan struct{}
	progress, batch  chan struct{}
	calls            atomic.Int32
}

func TestLiveSummaryConfigurationWithRealEngine(t *testing.T) {
	bin := os.Getenv("MONKEYAI_TEST_SUMMARY_ENGINE")
	if bin == "" {
		t.Skip("set MONKEYAI_TEST_SUMMARY_ENGINE to test live summary configuration")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	var current atomic.Pointer[summaryIntegrationRound]
	var batches, progresses atomic.Int32
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Tools    []json.RawMessage `json:"tools"`
			Messages []struct {
				Role    string          `json:"role"`
				Content json.RawMessage `json:"content"`
			} `json:"messages"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
			http.Error(w, "bad request", 400)
			return
		}
		var system string
		for _, m := range body.Messages {
			if m.Role == "system" || m.Role == "developer" {
				system += string(m.Content)
			}
		}
		phase := current.Load()
		text, reason := "summary fixture", "stop"
		var delta any = map[string]any{"content": text}
		if strings.Contains(system, "concrete increment from this completed tool batch") {
			batches.Add(1)
		} else if strings.Contains(system, "status describing the current tool progress") {
			progresses.Add(1)
		} else if len(body.Tools) > 0 {
			if phase.calls.Add(1) == 1 {
				close(phase.started)
				select {
				case <-phase.release:
				case <-ctx.Done():
					return
				}
				args, _ := json.Marshal(map[string]string{"code": "const r = await tools.Read({file_path:'fixture.txt'}); text(r.content);"})
				delta = map[string]any{"tool_calls": []any{map[string]any{"index": 0, "id": "read-fixture", "type": "function", "function": map[string]any{"name": "ExecuteCode", "arguments": string(args)}}}}
				reason = "tool_calls"
			} else {
				raw, _ := json.Marshal(body.Messages)
				if !strings.Contains(string(raw), "summary-fixture-marker") {
					t.Error("summary toggle lost the real tool output")
				}
				if phase.enabled {
					select {
					case <-phase.progress:
					case <-ctx.Done():
						return
					}
					select {
					case <-phase.batch:
					case <-ctx.Done():
						return
					}
				}
			}
		}
		w.Header().Set("Content-Type", "text/event-stream")
		raw, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"index": 0, "delta": delta, "finish_reason": reason}}})
		_, _ = fmt.Fprintf(w, "data: %s\n\ndata: [DONE]\n\n", raw)
	}))
	t.Cleanup(model.Close)
	a, auth := operationAppWithEngine(t, cancelIntegrationCatalog{url: model.URL}, engine.Options{Bin: bin}, access.SessionRead, access.ResourcesManage)
	a.router = jsonrpc.NewRouter()
	a.registerACP()
	a.registerConfig()
	stopped := make(chan *engine.TurnStopped, 4)
	a.engine.Handlers().TurnStopped = append(a.engine.Handlers().TurnStopped, func(stop *engine.TurnStopped) { stopped <- stop })
	a.engine.Handlers().Event = append(a.engine.Handlers().Event, func(ev *engine.Event) {
		phase := current.Load()
		if phase == nil {
			return
		}
		var signal chan struct{}
		if ev.Type == "tool_use_summary" {
			signal = phase.batch
		}
		if ev.Type == "tool_progress_summary" {
			signal = phase.progress
		}
		if signal != nil {
			select {
			case signal <- struct{}{}:
			default:
			}
		}
	})
	if err := a.ensureEngine(ctx); err != nil {
		t.Fatal(err)
	}
	wire := newRemoteTestTransport()
	conn, err := a.ConnectRemote(ctx, wire, auth)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(conn.Close)
	workspace := t.TempDir()
	if err := os.WriteFile(filepath.Join(workspace, "fixture.txt"), []byte("summary-fixture-marker"), 0600); err != nil {
		t.Fatal(err)
	}
	enabled := true
	created, err := a.engine.CreateSession(ctx, engine.CreateSessionParams{
		Cwd: workspace, PermissionMode: "bypassPermissions", ToolUseSummaries: &enabled,
		ModelConfig:    &engine.ModelConfig{Name: "fixture", Type: "openai-chat", Model: "fixture", BaseURL: model.URL, APIKey: "fixture", ContextWindow: 128000, MaxOutput: 1000},
		ResourceConfig: &engine.ResourceConfig{Revision: 1, Rules: []engine.ResourceRef{}, Skills: []engine.ResourceRef{}, Experts: []engine.ResourceRef{}, MCPConfig: engine.MCPConfig{Servers: []engine.MCPServer{}}},
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, enabled := range []bool{false, true, false} {
		phase := &summaryIntegrationRound{enabled: enabled, started: make(chan struct{}), release: make(chan struct{}), progress: make(chan struct{}, 8), batch: make(chan struct{}, 8)}
		current.Store(phase)
		beforeBatch, beforeProgress := batches.Load(), progresses.Load()
		result := make(chan error, 1)
		go func() { result <- a.engine.SendMessage(ctx, created.SessionID, "Read fixture.txt") }()
		select {
		case <-phase.started:
		case <-ctx.Done():
			t.Fatal("foreground request did not start")
		}
		reply, _ := fileProjectionRPC(t, wire, "_monkeyai/config/display/set", map[string]any{"tool_use_summaries": enabled})
		if reply.Error != nil {
			t.Fatalf("live setting failed: %+v", reply.Error)
		}
		if a.local.DisplayPreferences().ToolUseSummaries != enabled {
			t.Fatal("setting was not persisted")
		}
		close(phase.release)
		select {
		case err := <-result:
			if err != nil {
				t.Fatal(err)
			}
		case <-ctx.Done():
			t.Fatal("summary toggle interrupted tool execution")
		}
		select {
		case stop := <-stopped:
			if stop.StopReason == "error" {
				t.Fatalf("tool turn failed: %+v", stop)
			}
		case <-ctx.Done():
			t.Fatal("tool turn did not finish")
		}
		if gotBatch, gotProgress := batches.Load()-beforeBatch, progresses.Load()-beforeProgress; (gotBatch > 0) != enabled || (gotProgress > 0) != enabled {
			t.Fatalf("enabled=%v: actual batch requests=%d, progress requests=%d", enabled, gotBatch, gotProgress)
		}
	}
}
