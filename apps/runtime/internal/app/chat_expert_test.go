package app

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	configsync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
	"github.com/google/uuid"
)

func TestChatExpertGuards(t *testing.T) {
	a, _ := configApp(t, access.SessionRead)
	raw := json.RawMessage(`{"name":"需求评审","prompt":"列出歧义"}`)
	current := func() error { return nil }
	noConfirm := func(string) error { t.Fatal("不应发起确认"); return nil }
	if _, err := a.createChatExpert(t.Context(), raw, noConfirm, current); err == nil {
		t.Fatal("未登录不能创建")
	}
	var posts atomic.Int32
	api := expertImportRPCBackend(t, a, func(w http.ResponseWriter, r *http.Request) { posts.Add(1); w.WriteHeader(http.StatusForbidden) })
	a.resources = configsync.NewResourceSync(configsync.ResourceOptions{API: api, ProfileDir: a.opts.ProfileDir, UserID: a.opts.UserID})
	t.Cleanup(a.resources.Stop)
	for _, s := range []string{`{"name":"评审"}`, `{"name":"评审","prompt":" "}`, `{"name":"评审","prompt":"测试","confirmed":true}`, `{"name":"评审","prompt":"测试","id":"other"}`, `{"name":"评审","prompt":"测试","skill_ids":["draft:missing"]}`} {
		if _, err := a.createChatExpert(t.Context(), json.RawMessage(s), noConfirm, current); err == nil {
			t.Fatal(s)
		}
	}
	denied := errors.New("取消")
	if _, err := a.createChatExpert(t.Context(), raw, func(string) error { return denied }, current); !errors.Is(err, denied) {
		t.Fatal(err)
	}
	live := true
	if _, err := a.createChatExpert(t.Context(), raw, func(string) error { live = false; return nil }, func() error {
		if !live {
			return denied
		}
		return nil
	}); !errors.Is(err, denied) {
		t.Fatal(err)
	}
	if posts.Load() != 0 {
		t.Fatal("确认前、取消或会话失效后不应写入")
	}
	if result, err := a.createChatExpert(t.Context(), raw, func(string) error { return nil }, current); err == nil || result != nil || posts.Load() != 1 {
		t.Fatalf("拒绝后不能报告成功或重发：%v, %v", result, err)
	}
}

// 首次目录为空；写入回执不完整时仍可能已落盘。只允许重新读取，不得重发 POST。
func TestChatExpertWriteOutcomes(t *testing.T) {
	for _, tc := range []struct {
		name         string
		status       int
		refreshFails bool
		message      string
		reads        int32
	}{
		{"明确拒绝", http.StatusForbidden, false, "未创建专家", 0},
		{"请求超时", http.StatusRequestTimeout, false, "已刷新个人专家列表", 1},
		{"已保存但回执不完整", http.StatusCreated, false, "已刷新个人专家列表", 1},
		{"写入与核对均未确认", http.StatusServiceUnavailable, true, "未能核实最新列表", 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a, _ := configApp(t, access.SessionRead)
			id := uuid.NewString()
			var writes, reads atomic.Int32
			api := expertImportRPCBackend(t, a, func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/api/v1/experts" {
					http.NotFound(w, r)
					return
				}
				if r.Method == http.MethodPost {
					writes.Add(1)
					w.WriteHeader(tc.status)
					return
				}
				reads.Add(1)
				if tc.refreshFails {
					w.WriteHeader(http.StatusServiceUnavailable)
					return
				}
				rows := []any{}
				if writes.Load() > 0 && tc.status == http.StatusCreated {
					rows = append(rows, map[string]any{"id": id, "name": "评审", "revision": 1, "available": true})
				}
				_ = json.NewEncoder(w).Encode(map[string]any{"version": "v1", "experts": rows})
			})
			a.resources = configsync.NewResourceSync(configsync.ResourceOptions{API: api, ProfileDir: a.opts.ProfileDir, UserID: a.opts.UserID})
			t.Cleanup(a.resources.Stop)
			v, err := a.createChatExpert(t.Context(), json.RawMessage(`{"name":"评审","prompt":"确认验收标准"}`), func(string) error { return nil }, func() error { return nil })
			if v != nil || err == nil || !strings.Contains(err.Error(), tc.message) || writes.Load() != 1 || reads.Load() != tc.reads {
				t.Fatalf("结果=%v 错误=%v 写入=%d 核对=%d", v, err, writes.Load(), reads.Load())
			}
			if tc.status == http.StatusCreated && !slices.ContainsFunc(a.resources.ServerExperts(), func(e configsync.ServerExpert) bool { return e.ID == id }) {
				t.Fatal("报结果未知时目录仍是旧的")
			}
		})
	}
}

func TestChatExpertThroughEngine(t *testing.T) {
	bin := os.Getenv("MONKEYAI_TEST_SKILL_ENGINE")
	if bin == "" {
		t.Skip("需要本机引擎")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 45*time.Second)
	defer cancel()
	const name, prompt = "需求评审", "列出需求里的歧义，并给出追问。"
	id, skillID := uuid.NewString(), uuid.NewString()
	args, _ := json.Marshal(map[string]any{"name": name, "prompt": prompt, "skill_ids": []string{"account:" + skillID}})
	creator := managementTestModel(t, "mcp__desktop_skills__ExpertCreate", args, id)
	var useExpert, verified atomic.Bool
	model := chatExpertUseModel(t, creator.Config.Handler, prompt, &useExpert, &verified)
	var writes atomic.Int32
	var published <-chan struct{}
	a, _ := operationAppWithSessionDeps(t, cancelIntegrationCatalog{url: model.URL}, engine.Options{Bin: bin}, func(a *App, d *session.Deps) {
		a.scheduleKey = newScheduleKey()
		d.SkillTools = a.sessionSkillTools
		published = chatExpertAccount(t, a, id, skillID, &writes)
		a.library = session.NewLibrary(a.opts.ProfileDir, a.local, a.resources, func(string) {})
		d.Library, d.Resources = a.library, a.resources
	}, access.SessionRead)
	a.resources.Refresh(ctx, "skills", "experts")
	if !a.resources.Ready("experts") || len(a.resources.ServerExperts()) != 0 {
		t.Fatal("创建前的目录应已同步且为空")
	}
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
		_, err := a.sessions.Prompt(ctx, sid, []map[string]any{{"type": "text", "text": "创建一个需求评审专家"}}, conn)
		done <- err
	}()
	q := interactionFrame(t, wire, "_monkeyai/session/question")
	var p struct {
		SessionID string
		Questions []struct{ Header, Question string }
	}
	if err := json.Unmarshal(q.Params, &p); err != nil || p.SessionID != sid || len(p.Questions) != 1 {
		t.Fatalf("没有收到本会话的确认请求：%s", q.Params)
	}
	item := p.Questions[0]
	if item.Header != "创建专家" || !strings.Contains(item.Question, name) || !strings.Contains(item.Question, prompt) || !strings.Contains(item.Question, "review-check（account:"+skillID+"）") || writes.Load() != 0 {
		t.Fatalf("确认内容不完整或已提前写入：%+v", item)
	}
	reply, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": q.ID, "result": map[string]any{"answers": []any{map[string]any{"header": item.Header, "question": item.Question, "selected": []string{"确认执行"}}}}})
	wire.in <- reply
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	if writes.Load() != 1 {
		t.Fatalf("应恰好创建一次，实际 %d", writes.Load())
	}
	assertChatCreationReceipt(t, a, sid, "mcp__desktop_skills__ExpertCreate", id, name)
	select {
	case <-published:
	case <-ctx.Done():
		t.Fatal("没有刷新个人专家列表")
	}
	useExpert.Store(true)
	next, err := a.sessions.NewSession(ctx, t.TempDir(), map[string]any{"profile": id, "mode": "bypassPermissions", "model": "fixture"}, conn)
	if err != nil || objectOf(next["_meta"])["expertId"] != id {
		t.Fatalf("新会话未选中刚创建的专家：%v %v", next, err)
	}
	if _, err := a.sessions.Prompt(ctx, next["sessionId"].(string), []map[string]any{{"type": "text", "text": "请核对这份需求。"}}, conn); err != nil {
		t.Fatal(err)
	}
	if !verified.Load() {
		t.Fatal("新会话未同时采用角色设定和关联技能正文")
	}
}
