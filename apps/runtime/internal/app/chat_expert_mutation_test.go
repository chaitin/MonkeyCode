package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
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
	"github.com/chaitin/MonkeyAI/runtime/internal/expertflow"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	configsync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
	"github.com/google/uuid"
)

func TestExpertProfileIsPartial(t *testing.T) {
	name, desc, role := "新名称", "", "新角色"
	suffix := expertflow.Marker + "\n  " + chatOwnedWorkflow + "\n"
	old := map[string]any{"name": "原名", "description": "原简介", "prompt": "原角色" + suffix, "skill_ids": []string{"keep"}}
	for _, tc := range []struct {
		p    expertMutation
		want map[string]any
	}{
		{expertMutation{Name: &name}, map[string]any{"name": name}},
		{expertMutation{Description: &desc}, map[string]any{"name": "原名", "description": ""}},
		{expertMutation{Prompt: &role}, map[string]any{"name": "原名", "prompt": role + suffix}},
	} {
		got, _, err := tc.p.profileChanges("原名", old)
		if err != nil || !reflect.DeepEqual(got, tc.want) {
			t.Fatalf("改动范围错误：%v %v", got, err)
		}
	}
	bad := "角色" + suffix
	for _, p := range []expertMutation{{}, {Name: &desc}, {Prompt: &desc}, {Prompt: &bad}} {
		if _, _, err := p.profileChanges("原名", old); err == nil {
			t.Fatal("接受了无效或没有变化的修改")
		}
	}
}

// 列表和详情可分开撤权；写入由服务端版本决定，而非假定确认时的数据仍然有效。
type mutationAccount struct {
	id             string
	version        atomic.Int32
	shared, denied atomic.Bool
	unavailable    bool
	attempts       atomic.Int32
	reject         atomic.Int32
}

func (m *mutationAccount) attach(t *testing.T, a *App) {
	m.version.Store(1)
	api := expertImportRPCBackend(t, a, func(w http.ResponseWriter, r *http.Request) {
		v := m.version.Load()
		row := func() map[string]any {
			name := "合同专家"
			if v == 2 {
				name = "法务助手"
			}
			return map[string]any{"id": m.id, "name": name, "description": "审查合同", "prompt": "原角色" + expertflow.Marker + chatOwnedWorkflow, "user": map[string]string{"id": a.opts.UserID}, "ownership_type": "user", "available": true, "version": fmt.Sprint(v), "revision": v}
		}
		switch r.URL.Path {
		case "/api/v1/experts":
			rows := []any{}
			if v < 3 {
				e := row()
				if m.unavailable {
					e["available"] = false
				}
				if m.shared.Load() {
					e["ownership_type"] = "team"
				}
				rows = append(rows, e)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"version": fmt.Sprintf("%d-%t", v, m.shared.Load()), "experts": rows})
			return
		case "/api/v1/experts/" + m.id:
		default:
			http.NotFound(w, r)
			return
		}
		if r.Method == http.MethodGet {
			if v >= 3 {
				http.NotFound(w, r)
				return
			}
			e := row()
			if m.denied.Load() {
				e["user"] = map[string]string{"id": "another"}
			}
			w.Header().Set("ETag", fmt.Sprintf("\"%d\"", v))
			_ = json.NewEncoder(w).Encode(e)
			return
		}
		m.attempts.Add(1)
		if code := m.reject.Load(); code != 0 {
			w.WriteHeader(int(code))
			return
		}
		if r.Header.Get("If-Match") != fmt.Sprintf("\"%d\"", v) {
			w.WriteHeader(412)
			return
		}
		switch r.Method {
		case http.MethodPut:
			var b map[string]any
			if err := json.NewDecoder(r.Body).Decode(&b); err != nil || !reflect.DeepEqual(b, map[string]any{"name": "法务助手"}) {
				t.Errorf("改名误改其他字段：%v", b)
				w.WriteHeader(400)
				return
			}
			v = m.version.Add(1)
			w.Header().Set("ETag", fmt.Sprintf("\"%d\"", v))
			_ = json.NewEncoder(w).Encode(row())
		case http.MethodDelete:
			m.version.Store(3)
			w.WriteHeader(204)
		default:
			w.WriteHeader(405)
		}
	})
	a.resources = configsync.NewResourceSync(configsync.ResourceOptions{API: api, ProfileDir: a.opts.ProfileDir, UserID: a.opts.UserID})
	t.Cleanup(a.resources.Stop)
}
func mutationArgs(id, rev string, fields map[string]string) json.RawMessage {
	p := map[string]string{"id": id, "revision": rev}
	for k, v := range fields {
		p[k] = v
	}
	b, _ := json.Marshal(p)
	return b
}
func TestChatExpertMutationGuards(t *testing.T) {
	a, _ := configApp(t, access.SessionRead)
	m := mutationAccount{id: uuid.NewString()}
	m.attach(t, a)
	refresh := func() { a.resources.RefreshAfterMutation(t.Context(), []string{"experts"}) }
	refresh()
	ok := func() error { return nil }
	never := func(string) error { t.Fatal("不应向用户发出确认"); return nil }
	reject := errors.New("未确认")
	call := func(tool string, p json.RawMessage, confirm func(string) error, current func() error) error {
		_, err := a.mutateChatExpert(t.Context(), tool, p, confirm, current)
		return err
	}
	del := expertDeleteTool.Name
	upd := expertUpdateTool.Name
	arg := mutationArgs(m.id, "1", nil)
	for _, tc := range []struct {
		tool string
		p    json.RawMessage
	}{{del, mutationArgs("", "1", nil)}, {del, mutationArgs(m.id, "0", nil)}, {del, mutationArgs(m.id, "1", map[string]string{"route_id": "intake"})}, {upd, mutationArgs(m.id, "1", map[string]string{"workflow": "null"})}} {
		if err := call(tc.tool, tc.p, never, ok); err == nil {
			t.Fatal("未拒绝无效请求")
		}
	}
	m.denied.Store(true)
	if err := call(del, arg, never, ok); err == nil {
		t.Fatal("详情所有者不匹配仍允许操作")
	}
	m.denied.Store(false)
	if err := call(del, arg, func(string) error { return reject }, ok); !errors.Is(err, reject) {
		t.Fatal(err)
	}
	expired := false
	if err := call(del, arg, func(string) error { expired = true; return nil }, func() error {
		if expired {
			return reject
		}
		return nil
	}); !errors.Is(err, reject) {
		t.Fatal(err)
	}
	if err := call(del, arg, func(string) error { m.shared.Store(true); refresh(); return nil }, ok); err == nil {
		t.Fatal("确认期间失去权限仍可删除")
	}
	if err := call(del, arg, never, ok); err == nil {
		t.Fatal("非个人资源仍可操作")
	}
	if m.attempts.Load() != 0 {
		t.Fatal("未获授权却发出了写请求")
	}
	m.shared.Store(false)
	refresh()
	if err := call(del, arg, func(string) error { m.version.Store(2); return nil }, ok); err == nil || m.version.Load() != 2 || m.attempts.Load() != 1 {
		t.Fatal("确认期间的并发修改未阻止删除", err)
	}
	m.reject.Store(408)
	err := call(upd, mutationArgs(m.id, "2", map[string]string{"description": "新简介"}), func(string) error { return nil }, ok)
	if err == nil || !strings.Contains(err.Error(), "结果未知") || m.attempts.Load() != 2 {
		t.Fatal("超时后误报结果或自动重试", err)
	}
}

func TestUnavailableExpertOwnerManagement(t *testing.T) {
	a, _ := configApp(t, access.SessionRead)
	m := mutationAccount{id: uuid.NewString(), unavailable: true}
	m.attach(t, a)
	refresh := func() { a.resources.RefreshAfterMutation(t.Context(), []string{"experts"}) }
	refresh()
	if slices.ContainsFunc(a.expertCandidates("zh-CN"), func(e engine.ExpertCandidate) bool { return e.ID == m.id }) {
		t.Fatal("不可用专家不应出现在搜索结果中")
	}
	current := func() error { return nil }
	raw, _ := json.Marshal(map[string]string{"id": m.id})
	get := func() (any, error) { return a.getChatExpert(t.Context(), raw, "zh-CN", current) }
	m.shared.Store(true)
	refresh()
	if _, err := get(); err == nil {
		t.Fatal("不可用团队专家不应开放详情")
	}
	m.shared.Store(false)
	refresh()
	confirm := func(string) error { return nil }
	for _, tool := range []string{expertUpdateTool.Name, expertDeleteTool.Name} {
		d, err := get()
		if err != nil {
			t.Fatal(err)
		}
		rev := d.(map[string]any)["revision"].(string)
		var fields map[string]string
		if tool == expertUpdateTool.Name {
			fields = map[string]string{"name": "法务助手"}
		}
		if _, err := a.mutateChatExpert(t.Context(), tool, mutationArgs(m.id, rev, fields), confirm, current); err != nil {
			t.Fatal(err)
		}
		if tool == expertUpdateTool.Name {
			// 先让改名后的目录稳定，再为下一次删除读取版本。
			refresh()
		}
	}
	if m.attempts.Load() != 2 || m.version.Load() != 3 {
		t.Fatal("未完成改名和删除")
	}
	if _, err := get(); err == nil {
		t.Fatal("已删除的专家仍可读取")
	}
}

func TestExpertUpdateDeleteThroughEngine(t *testing.T) {
	bin := os.Getenv("MONKEYAI_TEST_SKILL_ENGINE")
	if bin == "" {
		t.Skip("需要本机引擎")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 45*time.Second)
	defer cancel()
	m := mutationAccount{id: uuid.NewString()}
	update := managementTestModel(t, "mcp__desktop_skills__ExpertUpdate", mutationArgs(m.id, "1", map[string]string{"name": "法务助手"}), "updated")
	del := managementTestModel(t, "mcp__desktop_skills__ExpertDelete", mutationArgs(m.id, "2", nil), "deleted")
	var deleting atomic.Bool
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if deleting.Load() {
			del.Config.Handler.ServeHTTP(w, r)
		} else {
			update.Config.Handler.ServeHTTP(w, r)
		}
	}))
	defer model.Close()
	a, _ := operationAppWithSessionDeps(t, cancelIntegrationCatalog{url: model.URL}, engine.Options{Bin: bin}, func(a *App, d *session.Deps) {
		m.attach(t, a)
		a.scheduleKey = newScheduleKey()
		d.SkillTools = a.sessionSkillTools
		d.ExpertCandidates = a.expertCandidates
		a.library = session.NewLibrary(a.opts.ProfileDir, a.local, a.resources, func(string) {})
		d.Library, d.Resources = a.library, a.resources
	}, access.SessionRead)
	renamed := make(chan struct{}, 1)
	a.resources.OnChanged = func(kind string) {
		if kind == "experts" && slices.ContainsFunc(a.expertCandidates("zh-CN"), func(e engine.ExpertCandidate) bool { return e.ID == m.id && e.Name == "法务助手" }) {
			select {
			case renamed <- struct{}{}:
			default:
			}
		}
	}
	a.resources.RefreshAfterMutation(ctx, []string{"experts"})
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
	for i, header := range []string{"修改专家资料", "删除整个专家"} {
		deleting.Store(i == 1)
		done := make(chan error, 1)
		go func() {
			_, err := a.sessions.Prompt(ctx, sid, []map[string]any{{"type": "text", "text": header}}, conn)
			done <- err
		}()
		q := interactionFrame(t, wire, "_monkeyai/session/question")
		var req struct {
			SessionID string
			Questions []struct{ Header, Question string }
		}
		if json.Unmarshal(q.Params, &req) != nil || req.SessionID != sid || len(req.Questions) != 1 {
			t.Fatalf("没有在原会话确认：%s", q.Params)
		}
		item := req.Questions[0]
		if item.Header != header || !strings.Contains(item.Question, m.id) || !strings.Contains(item.Question, "法务助手") || m.attempts.Load() != int32(i) {
			t.Fatalf("确认内容不符或提前写入：%+v", item)
		}
		ans, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": q.ID, "result": map[string]any{"answers": []any{map[string]any{"header": item.Header, "question": item.Question, "selected": []string{"确认执行"}}}}})
		wire.in <- ans
		select {
		case err := <-done:
			if err != nil {
				t.Fatal(err)
			}
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
		if m.attempts.Load() != int32(i+1) {
			t.Fatal("写入次数错误")
		}
		if i == 0 {
			select {
			case <-renamed:
			case <-ctx.Done():
				t.Fatal("保存后目录没有更新")
			}
		}
	}
	if rows := a.visibleExpertRows(m.id); len(rows) != 0 {
		t.Fatal("删除后目录仍可见", rows)
	}
}
