package app

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
)

func TestExpertAuthoringRoutes(t *testing.T) {
	never := func() (string, error) { t.Fatal("不应重复打开选择卡"); return "", nil }
	for _, mode := range []string{"requirements", "materials", "conversation"} {
		raw, _ := json.Marshal(map[string]string{"mode": mode})
		g, err := expertCreateGuidance(raw, never)
		n := 1
		if mode != "requirements" {
			n = 2
		}
		if err != nil || len(g.Methods) != n || g.Methods[n-1].Name != "expert-builder" {
			t.Fatal(mode, g.Methods, err)
		}
		if n == 2 && g.Methods[0].Name != "i-have-a-routine" {
			t.Fatal(mode, g.Methods)
		}
		for _, m := range g.Methods {
			if !strings.Contains(m.Instructions, "name: "+m.Name+"\n") {
				t.Fatal("缺少对应内置方法", m.Name)
			}
		}
	}
	for _, raw := range []string{`{}`, `{"mode":null}`, `{"mode":"bogus"}`, `{"mode":"choose","path":"private"}`} {
		if _, err := expertCreateGuidance(json.RawMessage(raw), never); err == nil {
			t.Fatal(raw)
		}
	}
	stop := errors.New("取消")
	g, err := expertCreateGuidance(json.RawMessage(`{"mode":"choose"}`), func() (string, error) { return "", stop })
	if !errors.Is(err, stop) || len(g.Methods) != 0 {
		t.Fatal(g, err)
	}
	for _, raw := range []string{`{"cancelled":true}`, `{"_meta":{"abandoned":true}}`, `{"answers":[{"header":"创建方式","question":"其他问题","selected":["描述需求"]}]}`} {
		if _, err := selectedExpertMode(json.RawMessage(raw)); err == nil {
			t.Fatal(raw)
		}
	}
}

// 模型只点创建引导；引擎发现、会话持有者、页面问题和结果回传走实际路径。
func TestExpertAuthoringPickerThroughEngine(t *testing.T) {
	bin := os.Getenv("MONKEYAI_TEST_SKILL_ENGINE")
	if bin == "" {
		t.Skip("需要本机引擎")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 45*time.Second)
	defer cancel()
	model := managementTestModel(t, "mcp__desktop_skills__ExpertCreateGuide", []byte(`{"mode":"choose"}`), "i-have-a-routine")
	var writes atomic.Int32
	a, _ := operationAppWithSessionDeps(t, cancelIntegrationCatalog{url: model.URL}, engine.Options{Bin: bin}, func(a *App, d *session.Deps) {
		a.scheduleKey = newScheduleKey()
		d.SkillTools = a.sessionSkillTools
		chatExpertAccount(t, a, uuid.NewString(), uuid.NewString(), &writes, false)
	}, access.SessionRead)
	gateway := httptest.NewServer(http.HandlerFunc(a.SkillHTTP))
	defer gateway.Close()
	a.AttachHTTP(gateway.URL, nil)
	wire := newRemoteTestTransport()
	wire.out = make(chan []byte, 512)
	conn := a.Connect(ctx, wire, true)
	defer conn.Close()
	s, err := a.sessions.NewSession(ctx, t.TempDir(), map[string]any{"mode": "bypassPermissions", "model": "fixture"}, conn)
	if err != nil {
		t.Fatal(err)
	}
	sid := s["sessionId"].(string)
	done := make(chan error, 1)
	go func() {
		_, err := a.sessions.Prompt(ctx, sid, []map[string]any{{"type": "text", "text": "建一个设计专家"}}, conn)
		done <- err
	}()
	q := interactionFrame(t, wire, "_monkeyai/session/question")
	var p struct {
		SessionID string
		Questions []struct {
			Header, Question string
			Options          []struct{ Label string }
		}
	}
	if err := json.Unmarshal(q.Params, &p); err != nil || p.SessionID != sid || len(p.Questions) != 1 || len(p.Questions[0].Options) != 3 {
		t.Fatal(string(q.Params))
	}
	item := p.Questions[0]
	for i, label := range []string{"描述需求", "用现有资料", "从对话中提炼"} {
		if item.Options[i].Label != label {
			t.Fatal(item.Options)
		}
	}
	reply, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": q.ID, "result": map[string]any{"answers": []any{map[string]any{"header": item.Header, "question": item.Question, "selected": []string{item.Options[2].Label}}}}})
	wire.in <- reply
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	stored, err := a.store.Page(sid, store.PageOptions{})
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range stored.ToolCalls {
		if c.Name == "mcp__desktop_skills__ExpertCreateGuide" && c.Status == "completed" && c.Output != nil && strings.Contains(*c.Output, "i-have-a-routine") && strings.Contains(*c.Output, "expert-builder") && writes.Load() == 0 {
			return
		}
	}
	t.Fatal("选择模式后应返回两份方法，不应写入账号")
}
