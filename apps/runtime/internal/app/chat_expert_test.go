package app

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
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

func TestChatExpertNamedKnowledgeBinding(t *testing.T) {
	a, _ := configApp(t, access.SessionRead)
	book, expert := uuid.NewString(), uuid.NewString()
	var writes atomic.Int32
	api := expertImportRPCBackend(t, a, func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "GET /api/v1/kb":
			if r.URL.Query().Get("q") != "茶典" {
				t.Error("未按知识库名称查询")
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"page": 1, "page_size": 100, "total_count": 1, "knowledge_bases": []any{map[string]any{"name": "茶典", "id": book, "enabled": true}}})
		case "GET /api/v1/experts/knowledge-support":
			_ = json.NewEncoder(w).Encode(map[string]any{"available": true, "version": 1})
		case "POST /api/v1/experts":
			var payload map[string]any
			if json.NewDecoder(r.Body).Decode(&payload) != nil || !reflect.DeepEqual(payload["knowledge_base_ids"], []any{book}) {
				t.Errorf("知识库写入不符：%v", payload)
			}
			writes.Add(1)
			w.Header().Set("ETag", `"1"`)
			_ = json.NewEncoder(w).Encode(map[string]any{"id": expert, "revision": 1, "name": "评茶", "ownership_type": "user", "user": map[string]string{"id": a.opts.UserID}})
		default:
			http.NotFound(w, r)
		}
	})
	a.resources = configsync.NewResourceSync(configsync.ResourceOptions{API: api, ProfileDir: a.opts.ProfileDir, UserID: a.opts.UserID})
	t.Cleanup(a.resources.Stop)
	raw := json.RawMessage(`{"name":"评茶","prompt":"鉴别","knowledge_bases":["茶典"]}`)
	for _, accept := range []bool{false, true} {
		_, err := a.createChatExpert(t.Context(), raw, func(label string) error {
			if !strings.Contains(label, "知识库：茶典（"+book+"）") || writes.Load() != 0 {
				t.Fatal(label)
			}
			if !accept {
				return errors.New("取消")
			}
			return nil
		}, func() error { return nil })
		if accept && (err != nil || writes.Load() != 1) || !accept && (err == nil || writes.Load() != 0) {
			t.Fatalf("确认=%v 写入=%d 错误=%v", accept, writes.Load(), err)
		}
	}
}

func TestChatExpertBindingAmbiguousName(t *testing.T) {
	choices := expertChoices{"one": "库存", "two": "库存"}
	if _, _, err := choices.resolve("连接器", "库存"); err == nil {
		t.Fatal("不应擅自选择同名资源")
	}
	if id, _, err := choices.resolve("连接器", "two"); err != nil || id != "two" {
		t.Fatal(id, err)
	}
}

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

const chatOwnedWorkflow = `[{"id":"intake","name":"需求分诊","steps":[{"id":"read","name":"核对需求","instructions":"列出材料缺口","exits":[{"when":"材料不足","to":"read"},{"when":"材料齐全","to":"sign"}]},{"id":"sign","name":"确认提交","instructions":"记录确认人","exits":[{"when":"确认","to":"completed"}]}]}]`
const chatPackageWorkflow = `{"version":2,"write_policies":{"default":{}},"routes":[{"id":"check","description":"技能内部核验","steps":[{"id":"fields","description":"核对字段","instructions":"检验必填项","write_policy":"default","transitions":{"manual":{"需补充":"fields","已齐备":"completed"}}}]}]}`

func TestChatExpertThroughEngine(t *testing.T)          { runChatExpertThroughEngine(t, false) }
func TestChatExpertWorkflowAcrossSessions(t *testing.T) { runChatExpertThroughEngine(t, true) }
func runChatExpertThroughEngine(t *testing.T, withFlow bool) {
	bin := os.Getenv("MONKEYAI_TEST_SKILL_ENGINE")
	if bin == "" {
		t.Skip("需要本机引擎")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 45*time.Second)
	defer cancel()
	const name, prompt = "需求评审", "列出需求里的歧义，并给出追问。"
	id, skillID := uuid.NewString(), uuid.NewString()
	input := map[string]any{"name": name, "prompt": prompt, "skill_ids": []string{"account:" + skillID}}
	if withFlow {
		input["workflows"] = chatOwnedWorkflow
	}
	args, _ := json.Marshal(input)
	creator := managementTestModel(t, "mcp__desktop_skills__ExpertCreate", args, id)
	var useExpert, verified atomic.Bool
	var model *httptest.Server
	if withFlow {
		findArgs, _ := json.Marshal(map[string]string{"id": id})
		finder := managementTestModel(t, "mcp__desktop_skills__ExpertGet", findArgs, "材料不足")
		model = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if useExpert.Load() {
				finder.Config.Handler.ServeHTTP(w, r)
			} else {
				creator.Config.Handler.ServeHTTP(w, r)
			}
		}))
		t.Cleanup(model.Close)
	} else {
		model = chatExpertUseModel(t, creator.Config.Handler, prompt, &useExpert, &verified)
	}
	var writes atomic.Int32
	var published <-chan struct{}
	a, _ := operationAppWithSessionDeps(t, cancelIntegrationCatalog{url: model.URL}, engine.Options{Bin: bin}, func(a *App, d *session.Deps) {
		a.scheduleKey = newScheduleKey()
		d.SkillTools = a.sessionSkillTools
		d.ExpertCandidates = a.expertCandidates
		published = chatExpertAccount(t, a, id, skillID, &writes, withFlow)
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
	if withFlow && (!strings.Contains(item.Question, "材料不足") || !strings.Contains(item.Question, "技能内部核验")) {
		t.Fatal("创建确认缺少自定义流程或技能包内流程")
	}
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
	created := assertChatCreationReceipt(t, a, sid, "mcp__desktop_skills__ExpertCreate", id, name)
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
	message := "请核对这份需求。"
	if withFlow {
		message = "显示这位专家自己的流程以及关联技能的流程。"
	}
	if _, err := a.sessions.Prompt(ctx, next["sessionId"].(string), []map[string]any{{"type": "text", "text": message}}, conn); err != nil {
		t.Fatal(err)
	}
	if withFlow {
		found := assertChatCreationReceipt(t, a, next["sessionId"].(string), "mcp__desktop_skills__ExpertGet", id, name)
		var c, f struct{ Workflows, Linked json.RawMessage }
		if json.Unmarshal([]byte(created), &c) != nil || json.Unmarshal([]byte(found), &f) != nil || !reflect.DeepEqual(c, f) {
			t.Fatalf("两段对话展示的图不一致：%s / %s", created, found)
		}
		var got, want any
		_ = json.Unmarshal(f.Workflows, &got)
		_ = json.Unmarshal([]byte(chatOwnedWorkflow), &want)
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("专家路线、步骤或分支未还原：%s", found)
		}
		for _, marker := range []string{skillID, "技能内部核验", "核对字段", "需补充", `"to":"fields"`} {
			if !strings.Contains(string(f.Linked), marker) {
				t.Fatalf("关联技能图缺少 %s：%s", marker, f.Linked)
			}
		}
	} else if !verified.Load() {
		t.Fatal("新会话未同时采用角色设定和关联技能正文")
	}
}
