package app

import (
	"context"
	"encoding/json"
	"fmt"
	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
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
)

// 模型替身按引擎实际暴露的工具模式发现并调用指定工具。
func managementTestModel(t *testing.T, name string, args []byte, receipt string) *httptest.Server {
	t.Helper()
	var round atomic.Int32
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Stream   bool
			Tools    []struct{ Function struct{ Name string } }
			Messages []struct {
				Role    string
				Content json.RawMessage
			}
		}
		if json.NewDecoder(r.Body).Decode(&req) != nil {
			w.WriteHeader(400)
			return
		}
		if !req.Stream {
			io.WriteString(w, `{"choices":[{"message":{"content":"测试"}}]}`)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		finish := "stop"
		delta := map[string]any{"role": "assistant", "content": "完成"}
		if len(req.Tools) > 0 {
			names := []string{}
			for _, v := range req.Tools {
				names = append(names, v.Function.Name)
			}
			n := round.Add(1)
			if n < 5 {
				tool := ""
				var input []byte
				last := ""
				if len(req.Messages) > 0 {
					last = string(req.Messages[len(req.Messages)-1].Content)
				}
				switch {
				case strings.Contains(last, receipt):
				case slices.Contains(names, name):
					tool = name
					input = args
				case slices.Contains(names, "ExecuteCode"):
					tool = "ExecuteCode"
					code := "text(await tools.ToolSearch({query:'" + name + "'}))"
					if n > 1 {
						code = "text((await tools." + name + "(" + string(args) + ")).content)"
					}
					input, _ = json.Marshal(map[string]string{"code": code})
				case slices.Contains(names, "ToolLoad"):
					tool = "ToolLoad"
					input, _ = json.Marshal(map[string]any{"ids": []string{name}})
				default:
					t.Errorf("没有技能工具或工具发现入口：%v", names)
				}
				if tool != "" {
					delta = map[string]any{"role": "assistant", "tool_calls": []any{map[string]any{"index": 0, "id": fmt.Sprint("skill-call-", n), "type": "function", "function": map[string]string{"name": tool, "arguments": string(input)}}}}
					finish = "tool_calls"
				}
			}
		}
		for _, choice := range []any{map[string]any{"index": 0, "delta": delta, "finish_reason": nil}, map[string]any{"index": 0, "delta": map[string]any{}, "finish_reason": finish}} {
			b, _ := json.Marshal(map[string]any{"choices": []any{choice}})
			fmt.Fprintf(w, "data: %s\n\n", b)
		}
		io.WriteString(w, "data: [DONE]\n\n")
	}))
	t.Cleanup(model.Close)
	return model
}

// 只替换模型回复；工具发现、工具执行、会话发起者身份及草稿文件投影都走实际路径。
func TestChatSkillCreateThroughEngine(t *testing.T) {
	bin := os.Getenv("MONKEYAI_TEST_SKILL_ENGINE")
	if bin == "" {
		t.Skip("需要本机引擎")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 45*time.Second)
	defer cancel()
	args, _ := json.Marshal(map[string]string{"slug": "meeting-check", "markdown": meetingMD})
	model := managementTestModel(t, "mcp__desktop_skills__SkillCreate", args, "draft:meeting-check")
	a, _ := operationAppWithSessionDeps(t, cancelIntegrationCatalog{url: model.URL}, engine.Options{Bin: bin}, func(a *App, d *session.Deps) { a.scheduleKey = newScheduleKey(); d.SkillTools = a.sessionSkillTools }, access.SessionRead)
	gateway := httptest.NewServer(http.HandlerFunc(a.SkillHTTP))
	defer gateway.Close()
	a.AttachHTTP(gateway.URL, nil)
	wire := newRemoteTestTransport()
	wire.out = make(chan []byte, 512)
	conn := a.Connect(ctx, wire, true)
	defer conn.Close()
	cwd := t.TempDir()
	created, err := a.sessions.NewSession(ctx, cwd, map[string]any{"mode": "bypassPermissions", "model": "fixture"}, conn)
	if err != nil {
		t.Fatal(err)
	}
	sid := created["sessionId"].(string)
	if _, err = a.sessions.Prompt(ctx, sid, []map[string]any{{"type": "text", "text": "创建会议待办检查草稿"}}, conn); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(cwd, draftBase, "meeting-check", draftManifest))
	if err != nil || string(data) != meetingMD {
		t.Fatal("真实工具没有创建草稿", err)
	}
	stored, err := a.store.Get(sid)
	if err != nil || len(stored.Files) != 1 || filepath.Base(stored.Files[0].Path) != draftManifest {
		t.Fatalf("会话缺少草稿卡的文件来源：%v %v", stored.Files, err)
	}
	assertChatCreationReceipt(t, a, sid, "mcp__desktop_skills__SkillCreate", "draft:meeting-check", "meeting-check")
}

// 验证真实引擎产出的结果经阅读投影后，仍挂在原助手消息上，且不预载角色设定或技能全文。
func assertChatCreationReceipt(t *testing.T, a *App, sid, tool, id, name string) string {
	t.Helper()
	page, err := a.store.Page(sid, store.PageOptions{})
	if err != nil {
		t.Fatal(err)
	}
	out, err := readingHistory(t.Context(), page, "page", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	visible := out.(*store.HistoryPage)
	for _, m := range visible.Messages {
		for _, p := range m.Parts {
			c := visible.ToolCalls[p.ToolCallID]
			if m.Role != "assistant" || p.Type != "tool_call" || c == nil || c.Name != tool {
				continue
			}
			if c.Status != "completed" || c.Output == nil || c.Input != nil {
				t.Fatalf("创建卡片缺少回执或预载了完整参数：%+v", c)
			}
			var r struct{ ID, Name, Status string }
			if err := json.Unmarshal([]byte(*c.Output), &r); err != nil || r.ID != id || r.Name != name || tool == "mcp__desktop_skills__ExpertCreate" && r.Status != "created" {
				t.Fatalf("创建回执不符：%s", *c.Output)
			}
			return *c.Output
		}
	}
	t.Fatalf("精简历史没有保留 %s 的创建卡片", tool)
	return ""
}
