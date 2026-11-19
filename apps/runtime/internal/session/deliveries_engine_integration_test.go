// [INPUT]: 显式指定的真实引擎、stdio 适配器、本机模型替身与内置 PresentFiles。
// [OUTPUT]: 验证协议协商、可信调用元数据、原始工具参数核对和事实落盘。
// [POS]: 跨进程契约回归；没有指定验收二进制时明确跳过。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"strings"
)

func TestDeliveriesWithRealEngine(t *testing.T) {
	for _, model := range []string{"test", "deepseek-fixture"} {
		t.Run(model, func(t *testing.T) { testDeliveriesWithRealEngine(t, model) })
	}
}

func testDeliveriesWithRealEngine(t *testing.T, modelName string) {
	bin := os.Getenv("MONKEYAI_TEST_DELIVERIES_ENGINE")
	if bin == "" {
		t.Skip("设置 MONKEYAI_TEST_DELIVERIES_ENGINE 后核验真实引擎契约")
	}
	var id string
	profile, cwd := t.TempDir(), t.TempDir()
	path := filepath.Join(cwd, "report.pdf")
	if err := os.WriteFile(path, []byte("fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	disk, err := store.NewStore(profile, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer disk.FlushAll()
	m := &Manager{deps: Deps{Store: disk, Clients: NewRegistry(nil)}, sessions: map[string]*LiveSession{}, deliveryEvent: make(chan struct{})}
	var issued atomic.Bool
	arguments, _ := json.Marshal(map[string]any{"items": []any{map[string]any{"target": path, "title": "报告"}}})
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Messages []struct {
				Content json.RawMessage `json:"content"`
			} `json:"messages"`
			Stream bool              `json:"stream"`
			Tools  []json.RawMessage `json:"tools"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
			w.WriteHeader(400)
			return
		}
		if !body.Stream {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"choices":[{"message":{"role":"assistant","content":"报告"}}]}`))
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		delta, reason := map[string]any{"role": "assistant", "content": "报告已交付"}, "stop"
		if len(body.Tools) > 0 && issued.CompareAndSwap(false, true) {
			catalogFound := false
			for _, message := range body.Messages {
				var content string
				if json.Unmarshal(message.Content, &content) == nil && strings.Contains(content, `"name":"PresentFiles"`) && strings.Contains(content, `"input_schema"`) {
					catalogFound = true
				}
			}
			if modelName == "test" {
				for _, raw := range body.Tools {
					var definition struct {
						Function struct {
							Name   string          `json:"name"`
							Schema json.RawMessage `json:"parameters"`
						} `json:"function"`
					}
					if json.Unmarshal(raw, &definition) == nil && definition.Function.Name == "PresentFiles" && strings.Contains(string(definition.Function.Schema), `"items"`) {
						catalogFound = true
					}
				}
			}
			if !catalogFound {
				t.Error("首次请求没有内置 PresentFiles 的完整定义")
			}
			code, _ := json.Marshal(map[string]string{"code": "text((await tools.PresentFiles(" + string(arguments) + ")).content);"})
			delta = map[string]any{"role": "assistant", "tool_calls": []any{map[string]any{"index": 0, "id": "provider-delivery-call", "type": "function", "function": map[string]any{"name": "ExecuteCode", "arguments": string(code)}}}}
			if modelName == "test" {
				delta = map[string]any{"role": "assistant", "tool_calls": []any{map[string]any{"index": 0, "id": "provider-delivery-call", "type": "function", "function": map[string]any{"name": "PresentFiles", "arguments": string(arguments)}}}}
			}
			reason = "tool_calls"
		}
		for _, choice := range []any{map[string]any{"index": 0, "delta": delta}, map[string]any{"index": 0, "delta": map[string]any{}, "finish_reason": reason}} {
			data, _ := json.Marshal(map[string]any{"id": "delivery-fixture", "object": "chat.completion.chunk", "choices": []any{choice}})
			_, _ = fmt.Fprintf(w, "data: %s\n\n", data)
		}
		_, _ = w.Write([]byte("data: [DONE]\n\n"))
	}))
	defer model.Close()
	e, err := engine.NewOhMyAgent(engine.Options{Bin: bin, ProfileDir: profile})
	if err != nil {
		t.Fatal(err)
	}
	defer e.Stop()
	m.deps.Engine = e
	e.Handlers().Delivery = append(e.Handlers().Delivery, m.onDeliveryRequest)
	recordErrors := make(chan error, 16)
	e.Handlers().Message = append(e.Handlers().Message, func(exchange engine.Exchange) {
		m.mu.Lock()
		defer m.mu.Unlock()
		if id == "" || exchange.SessionID != id {
			return
		}
		if _, err := disk.Record(id, store.EventInput{Direction: exchange.Direction, Message: exchange.Message, RequestMethod: exchange.RequestMethod}); err != nil {
			recordErrors <- err
			return
		}
		close(m.deliveryEvent)
		m.deliveryEvent = make(chan struct{})
	})
	stopped := make(chan *engine.TurnStopped, 4)
	e.Handlers().TurnStopped = append(e.Handlers().TurnStopped, func(event *engine.TurnStopped) { stopped <- event })
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	if _, err = e.Start(ctx); err != nil {
		t.Fatal(err)
	}
	prepared, err := e.PrepareSession(ctx)
	if err != nil {
		t.Fatal(err)
	}
	info, err := disk.Create(&store.SessionInfo{ID: prepared, Cwd: cwd, Mode: "auto", Status: "created"})
	if err != nil {
		t.Fatal(err)
	}
	m.mu.Lock()
	id = prepared
	m.sessions[id] = newLiveSession(info, PhaseRunning)
	m.mu.Unlock()
	_, err = e.CreateSession(ctx, engine.CreateSessionParams{
		SessionID: id, Cwd: cwd, PermissionMode: "bypassPermissions", Model: "test",
		ModelConfig:    &engine.ModelConfig{Name: "test", Type: "openai-chat", Model: modelName, BaseURL: model.URL, APIKey: "fixture", ContextWindow: 128000, MaxOutput: 1000},
		ResourceConfig: &engine.ResourceConfig{Revision: 1, Rules: []engine.ResourceRef{}, Skills: []engine.ResourceRef{}, Experts: []engine.ResourceRef{}, BuiltinTools: engine.ToolFilter{}, MCPConfig: engine.MCPConfig{Servers: []engine.MCPServer{}}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err = e.SendMessage(ctx, id, "请交付报告"); err != nil {
		t.Fatal(err)
	}
	select {
	case event := <-stopped:
		if event.Error != "" {
			t.Fatal(event.Error)
		}
	case err := <-recordErrors:
		t.Fatal(err)
	case <-ctx.Done():
		t.Fatal("真实引擎未完成交付轮次", ctx.Err())
	}
	expected, err := filepath.EvalSymlinks(path)
	if err != nil {
		t.Fatal(err)
	}
	page, err := disk.Page(id, store.PageOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Deliveries) != 1 {
		for _, tool := range page.ToolCalls {
			t.Logf("实际工具记录: %+v", tool)
		}
		t.Fatalf("没有持久交付事实：%+v", page.ToolCalls)
	}
	d := page.Deliveries[0]
	if len(d.Items) != 1 || d.Items[0].Target != expected || d.ToolCallID == "" || d.TurnID == "" || d.Presentation.Status != "not_requested" {
		t.Fatalf("交付事实不完整：%+v", d)
	}
	tool, err := disk.ToolCall(id, d.ToolCallID)
	if err != nil || tool == nil || tool.Name != store.DeliveryToolName || tool.Status != "completed" {
		t.Fatalf("真实工具调用未成功：%+v %v", tool, err)
	}
	if _, err = os.Stat(filepath.Join(profile, "runtime", "sessions", id, "deliveries.json")); err != nil {
		t.Fatal("独立账本未落盘", err)
	}
	select {
	case err := <-recordErrors:
		t.Fatal(err)
	default:
	}
}
