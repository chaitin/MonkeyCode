// [INPUT]: 本机 ACP、远程持久写入、创建回执与可阻塞的规则及专家列表。
// [OUTPUT]: 验证创建只提交一次，写入期间发出的旧列表保留新规则，后续目录可正常撤下规则；编辑和删除在会话资源重新编目前即可读取。
// [POS]: 设置页新建规则的端到端回归，两种入口共用测试控制面。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	configsync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
	"github.com/google/uuid"
)

func TestRuleCreationReturnsWhileDirectoriesAreBlocked(t *testing.T) {
	for _, transport := range []string{"local", "relay"} {
		t.Run(transport, func(t *testing.T) {
			a, auth := configApp(t, access.ResourcesManage, access.SessionRead)
			id := uuid.NewString()
			other := map[string]any{"id": uuid.NewString(), "name": "已有规则", "content": "已有正文"}
			created := map[string]any{"id": id, "name": "已保存的名称", "content": "已保存的正文", "revision": 1, "ownership_type": "user", "user": map[string]any{"id": a.opts.UserID}}
			var posts, gets atomic.Int32
			started := make(chan string, 4)
			release := make(chan struct{})
			unblock := sync.OnceFunc(func() { close(release) })
			defer unblock()
			api := expertImportRPCBackend(t, a, func(w http.ResponseWriter, r *http.Request) {
				switch {
				case r.Method == "POST" && r.URL.Path == "/api/v1/rules":
					posts.Add(1)
					w.Header().Set("ETag", `"1"`)
					_ = json.NewEncoder(w).Encode(created)
				case r.Method == "GET" && (r.URL.Path == "/api/v1/rules" || r.URL.Path == "/api/v1/experts"):
					gets.Add(1)
					started <- r.URL.Path
					select {
					case <-release:
					case <-r.Context().Done():
						return
					}
					list := map[string]any{"version": "v1", "experts": []any{}}
					if r.URL.Path == "/api/v1/rules" {
						list = map[string]any{"version": "v1", "rules": []any{other}}
					}
					_ = json.NewEncoder(w).Encode(list)
				default:
					t.Errorf("意外请求 %s %s", r.Method, r.URL)
					w.WriteHeader(500)
				}
			})
			a.resources = configsync.NewResourceSync(configsync.ResourceOptions{API: api, ProfileDir: a.opts.ProfileDir, UserID: a.opts.UserID})
			t.Cleanup(a.resources.Stop)
			done := make(chan struct{})
			go func() { defer close(done); a.resources.Refresh(t.Context(), "rules", "experts") }()
			for range 2 {
				select {
				case <-started:
				case <-time.After(3 * time.Second):
					t.Fatal("目录请求未开始")
				}
			}
			params := map[string]any{"kind": "rule", "input": map[string]any{"name": "草稿", "content": "草稿正文"}}
			if transport == "local" {
				reply, _ := fileProjectionRPC(t, expertImportLocalRPC(t, a), "_monkeyai/resources/save", params)
				var saved struct {
					Config struct {
						Server struct{ Rules []configsync.ServerRule }
					}
				}
				if err := json.Unmarshal(reply.Result, &saved); err != nil || len(saved.Config.Server.Rules) != 1 || saved.Config.Server.Rules[0].ID != id {
					t.Fatalf("创建回执缺少新规则 %s", reply.Result)
				}
			} else {
				a.registerOperations()
				params["_meta"] = map[string]any{"operationId": uuid.NewString()}
				response := make(chan *httptest.ResponseRecorder, 1)
				go func() { response <- writeResourceHTTP(t, a, auth, "_monkeyai/resources/save", params) }()
				select {
				case w := <-response:
					var receipt struct{ Result struct{ ResourceID string } }
					if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &receipt) != nil || receipt.Result.ResourceID != id {
						t.Fatalf("远程创建回执 %d %s", w.Code, w.Body)
					}
				case <-time.After(5 * time.Second):
					t.Fatal("规则创建仍在等待目录")
				}
			}
			rows := a.resources.ServerRules()
			if len(rows) != 1 || rows[0].Scope != "mine" || rows[0].Name != created["name"] || rows[0].Content != created["content"] || rows[0].Version == "" || a.resources.RulesReady() {
				t.Fatalf("创建回执的规则投影错误 %+v", rows)
			}
			unblock()
			<-done
			rows = a.resources.ServerRules()
			if len(rows) != 2 || rows[0].ID != id || rows[1].ID != other["id"] || !a.resources.RulesReady() || gets.Load() != 2 || posts.Load() != 1 {
				t.Fatalf("在途目录覆盖了创建结果或产生重复请求 %+v GET=%d POST=%d", rows, gets.Load(), posts.Load())
			}
			a.resources.Refresh(t.Context(), "rules")
			rows = a.resources.ServerRules()
			if len(rows) != 1 || rows[0].ID != other["id"] {
				t.Fatalf("新一轮目录未生效 %+v", rows)
			}
		})
	}
}

func TestRuleEditAndDeleteKeepOnlyNecessaryRequests(t *testing.T) {
	a, _ := configApp(t, access.ResourcesManage, access.SessionRead)
	id := uuid.NewString()
	old := map[string]any{"id": id, "name": "原名", "content": "旧正文", "required": true, "revision": 1, "ownership_type": "user", "user": map[string]any{"id": a.opts.UserID}}
	var reads, edits, deletes atomic.Int32
	started := make(chan struct{}, 1)
	release := make(chan struct{})
	unblock := sync.OnceFunc(func() { close(release) })
	defer unblock()
	api := expertImportRPCBackend(t, a, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == "GET" && r.URL.Path == "/api/v1/rules":
			if reads.Add(1) > 1 {
				select {
				case started <- struct{}{}:
				default:
				}
				<-release
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"version": "v1", "rules": []any{old}})
		case r.Method == "PUT" && r.URL.Path == "/api/v1/rules/"+id && r.Header.Get("If-Match") == `"1"`:
			edits.Add(1)
			w.Header().Set("ETag", `"2"`)
			_ = json.NewEncoder(w).Encode(map[string]any{"id": id, "name": "新名", "content": "新正文", "revision": 2, "ownership_type": "user", "user": old["user"]})
		case r.Method == "GET" && r.URL.Path == "/api/v1/experts":
			<-release
			_ = json.NewEncoder(w).Encode(map[string]any{"version": "v1", "experts": []any{}})
		case r.Method == "DELETE" && r.URL.Path == "/api/v1/rules/"+id && r.Header.Get("If-Match") == `"2"`:
			deletes.Add(1)
			w.WriteHeader(http.StatusNoContent)
		default:
			t.Errorf("意外请求 %s %s", r.Method, r.URL)
			w.WriteHeader(500)
		}
	})
	a.resources = configsync.NewResourceSync(configsync.ResourceOptions{API: api, ProfileDir: a.opts.ProfileDir, UserID: a.opts.UserID})
	t.Cleanup(a.resources.Stop)
	wire := expertImportLocalRPC(t, a)
	fileProjectionRPC(t, wire, "_monkeyai/config/sync", map[string]any{"kind": "rule"})
	refreshed := make(chan struct{})
	go func() { defer close(refreshed); a.resources.Refresh(t.Context(), "rules") }()
	select {
	case <-started:
	case <-time.After(3 * time.Second):
		t.Fatal("规则列表未进入在途读取")
	}
	background := map[string]any{"catalogRefresh": "background"}
	fileProjectionRPC(t, wire, "_monkeyai/resources/save", map[string]any{"_meta": background, "kind": "rule", "id": id, "etag": `"1"`, "input": map[string]any{"name": "新名", "content": "新正文"}})
	unblock()
	<-refreshed
	rows := a.resources.ServerRules()
	if len(rows) != 1 || rows[0].Name != "新名" || rows[0].Content != "新正文" || !rows[0].Required {
		t.Fatalf("旧列表覆盖了新内容或丢失目录属性 %+v", rows)
	}
	if rules := a.configView()["resourceRules"].([]session.ConversationRule); len(rules) != 1 || rules[0].Content != "新正文" || !rules[0].Required {
		t.Fatalf("设置页未使用已经确认的规则 %v", rules)
	}
	fileProjectionRPC(t, wire, "_monkeyai/resources/delete", map[string]any{"_meta": background, "kind": "rule", "id": id, "etag": `"2"`})
	if len(a.configView()["resourceRules"].([]session.ConversationRule)) != 0 || len(a.resources.ServerRules()) != 0 || reads.Load() != 2 || edits.Load() != 1 || deletes.Load() != 1 {
		t.Fatalf("规则目录未更新或发生重复请求，GET=%d PUT=%d DELETE=%d", reads.Load(), edits.Load(), deletes.Load())
	}
}
