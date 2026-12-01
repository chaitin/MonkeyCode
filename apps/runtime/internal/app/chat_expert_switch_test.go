package app

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func TestChatExpertSwitchRejectsInvalidRequests(t *testing.T) {
	a, _ := configApp(t, access.SessionRead)
	for _, raw := range []string{`{"mode":"session"}`, `{"mode":"task","id":""}`, `{"mode":"session","id":"missing"}`, `{"mode":"return","id":"other"}`, `{"mode":"session","id":null}`, `{"mode":"task","id":"x","continue_task":false}`, `{"mode":"return","sessionId":"victim"}`} {
		if _, err := a.requestChatExpertSwitch("s", json.RawMessage(raw), nil, nil, 0); err == nil {
			t.Errorf("接受了无效参数 %s", raw)
		}
	}
}

// Only model responses are scripted. Assert the role in the actual provider
// request, not just in the tool receipt or the desktop session metadata.
func TestChatExpertHandoffThroughEngine(t *testing.T) {
	bin := os.Getenv("MONKEYAI_TEST_SKILL_ENGINE")
	if bin == "" {
		t.Skip("需要本机引擎")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 45*time.Second)
	defer cancel()
	const tool = "mcp__desktop_skills__ExpertSwitch"
	const marker = "ROLE_PROOF_7289"
	cwd := t.TempDir()
	pdf := filepath.Join(cwd, "报告.pdf")
	if err := os.WriteFile(pdf, []byte("pdf"), 0600); err != nil {
		t.Fatal(err)
	}
	presentArgs, _ := json.Marshal(map[string]any{"items": []any{map[string]string{"target": pdf}}, "display": "auto"})
	present := managementTestModel(t, "PresentFiles", presentArgs, "verifiedAt")
	var delivering atomic.Bool
	checkInput := make(chan func(), 1)
	actions := []*httptest.Server{managementTestModel(t, tool, []byte(`{"mode":"task","id":"reviewer"}`), "pending"), nil, managementTestModel(t, tool, []byte(`{"mode":"return","continue_task":true}`), "pending"), managementTestModel(t, tool, []byte(`{"mode":"session","id":"reviewer"}`), "pending"), nil}
	var phase atomic.Int32
	var continued atomic.Int32
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data, _ := io.ReadAll(r.Body)
		r.Body = io.NopCloser(bytes.NewReader(data))
		var req struct {
			Stream   bool
			Messages []struct {
				Role    string
				Content json.RawMessage
			}
			Tools []json.RawMessage
		}
		_ = json.Unmarshal(data, &req)
		i := phase.Load()
		isContinuation := false
		if req.Stream && len(req.Tools) > 0 && len(req.Messages) > 0 {
			last := req.Messages[len(req.Messages)-1]
			if last.Role == "tool" && strings.Contains(string(last.Content), "pending") && (i == 0 && !delivering.Load() || i == 2 || i == 3) {
				t.Error("交接已登记，原专家不应再请求模型回复")
				w.Header().Set("Content-Type", "text/event-stream")
				io.WriteString(w, "data: {\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
				return
			}
			isContinuation = last.Role == "user" && strings.Contains(string(last.Content), "专家交接已完成")
			if isContinuation || i == 1 || i == 4 {
				var system string
				for _, msg := range req.Messages {
					if msg.Role == "system" {
						system += string(msg.Content)
					}
				}
				if strings.Contains(system, marker) != (i != 2) || strings.Contains(system, "# 当前专家调用范围") != (i < 2) {
					t.Errorf("阶段 %d 没有使用正确的专家和范围", i)
				}
				if isContinuation {
					if i == 0 && delivering.CompareAndSwap(false, true) {
						(<-checkInput)()
					}
					continued.Add(1)
					if !bytes.Contains(data, []byte("原始材料北桥")) {
						t.Error("交接丢失原始材料")
					}
				}
			}
		}
		if i == 0 && delivering.Load() {
			present.Config.Handler.ServeHTTP(w, r)
			return
		}
		if !isContinuation && actions[i] != nil {
			actions[i].Config.Handler.ServeHTTP(w, r)
			return
		}
		if !req.Stream {
			io.WriteString(w, `{"choices":[{"message":{"content":"测试"}}]}`)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, `data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"已处理"},"finish_reason":"stop"}]}`+"\n\ndata: [DONE]\n\n")
	}))
	defer model.Close()
	a, _ := operationAppWithSessionDeps(t, cancelIntegrationCatalog{url: model.URL}, engine.Options{Bin: bin}, func(a *App, d *session.Deps) {
		_, err := session.SetLocalExperts(a.opts.ProfileDir, []any{map[string]any{"id": "reviewer", "name": "审阅专家", "prompt": marker, "default_model": "", "connectors": []any{}, "builtin_tools": map[string]any{}, "skill_ids": []any{}, "rule_ids": []any{}}}, nil)
		if err != nil {
			t.Fatal(err)
		}
		a.library.Refresh()
		a.scheduleKey = newScheduleKey()
		d.SkillTools = a.sessionSkillTools
		d.ExpertCandidates = a.expertCandidates
	}, access.SessionRead)
	stops := make(chan struct{}, 12)
	h := a.engine.Handlers()
	h.TurnStopped = append(h.TurnStopped, func(*engine.TurnStopped) { stops <- struct{}{} })
	gateway := httptest.NewServer(http.HandlerFunc(a.SkillHTTP))
	defer gateway.Close()
	a.AttachHTTP(gateway.URL, nil)
	wire := newRemoteTestTransport()
	wire.out = make(chan []byte, 2048)
	conn := a.Connect(ctx, wire, true)
	defer conn.Close()
	r, err := a.sessions.NewSession(ctx, cwd, map[string]any{"model": "fixture", "mode": "bypassPermissions"}, conn)
	if err != nil {
		t.Fatal(err)
	}
	sid := r["sessionId"].(string)
	checkInput <- func() {
		ids, err := a.store.InputSelection(sid)
		if err != nil || !slices.Equal(ids, []string{"title", "image"}) {
			t.Errorf("续办选区错误：%v %v", ids, err)
		}
		if owner, _, _, _ := a.sessions.SkillCaller(sid); owner != nil {
			t.Error("续办轮不应取得账号管理权限")
		}
	}
	for i, request := range []string{"请调用审阅专家检查原始材料北桥", "把上一条修改得更短", "交还给原助手并继续别的事", "切换到审阅专家", "下一条消息"} {
		phase.Store(int32(i))
		if i == 0 {
			_, err = a.sessions.Queue(ctx, session.QueueRequest{SessionID: sid, Action: "add", ID: "original-input", Text: request, SendIfIdle: true, HasCanvasNodes: true, CanvasNodes: []store.CanvasNodeRef{{ID: "title", Title: "标题", NodeType: "text"}, {ID: "image", Title: "主图", NodeType: "image"}}}, conn)
		} else {
			_, err = a.sessions.Prompt(ctx, sid, []map[string]any{{"type": "text", "text": request}}, conn)
		}
		if err != nil {
			t.Fatal(i, err)
		}
		n := 1
		if i == 0 || i == 2 {
			n = 2
		}
		for range n {
			select {
			case <-stops:
			case <-ctx.Done():
				t.Fatalf("阶段 %d 没有完成交接", i)
			}
		}
		info, err := a.store.Get(sid)
		if err != nil || (info.ExpertID == "reviewer") != (i != 2) || (info.ReturnExpertID != nil) != (i < 2) || info.ReturnExpertID != nil && *info.ReturnExpertID != "" {
			t.Fatalf("阶段 %d 身份错误：%+v，%v", i, info, err)
		}
	}
	page, err := a.store.Page(sid, store.PageOptions{})
	if err != nil {
		t.Fatal(err)
	}
	users := 0
	if len(page.Deliveries) != 1 || page.Deliveries[0].InputID != "original-input" || page.Deliveries[0].Presentation.Status != "pending" {
		t.Fatalf("续办未将首次展示交还原窗口：%+v", page.Deliveries)
	}
	other := a.Connect(ctx, newRemoteTestTransport(), true)
	defer other.Close()
	if _, err := a.sessions.DeliveryResult(sid, page.Deliveries[0].ID, "dispatched", "", other); err == nil {
		t.Fatal("其他窗口抢到预览回执")
	}
	if _, err := a.sessions.DeliveryResult(sid, page.Deliveries[0].ID, "dispatched", "", conn); err != nil {
		t.Fatal(err)
	}
	for _, m := range page.Messages {
		if m.Role == "user" {
			users++
		}
	}
	if users != 5 || continued.Load() != 2 || len(a.store.List()) != 1 {
		t.Fatalf("用户输入 %d 条，续办 %d 次，会话 %d 个", users, continued.Load(), len(a.store.List()))
	}
}
