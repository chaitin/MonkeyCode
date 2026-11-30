package app

import (
	"context"
	"encoding/json"
	"fmt"
	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	configsync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
	"net/http"
	"net/http/httptest"
	"os"
	"sync/atomic"
	"testing"
	"time"
)

func TestNativeExpertSearchThroughEngine(t *testing.T) {
	bin := os.Getenv("MONKEYAI_TEST_SKILL_ENGINE")
	if bin == "" {
		t.Skip("需要本机引擎")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 40*time.Second)
	defer cancel()
	// 每个阶段使用相同的会话，模型只负责发出搜索请求。账号目录走真实同步路径。
	var phase atomic.Int32
	queries := []string{"采购", "采购", "风控", "采购", "风控"}
	models := make([]*httptest.Server, len(queries))
	for i, q := range queries {
		args, _ := json.Marshal(map[string]string{"query": q})
		models[i] = managementTestModel(t, "ExpertSearch", args, "total")
	}
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { models[phase.Load()].Config.Handler.ServeHTTP(w, r) }))
	defer model.Close()
	var version atomic.Int32
	a, _ := operationAppWithSessionDeps(t, cancelIntegrationCatalog{url: model.URL}, engine.Options{Bin: bin}, func(a *App, d *session.Deps) {
		api := expertImportRPCBackend(t, a, func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/api/v1/experts" {
				http.NotFound(w, r)
				return
			}
			v := version.Load()
			rows := []any{}
			if v == 1 || v == 2 {
				label := "采购"
				if v == 2 {
					label = "风控"
				}
				rows = append(rows, map[string]any{"id": "expert-contract", "name": "Reviewer", "name_i18n": map[string]string{"zh-CN": label}, "available": true, "version": "same-package", "ownership_type": "team"})
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"version": fmt.Sprint(v), "experts": rows})
		})
		a.resources = configsync.NewResourceSync(configsync.ResourceOptions{API: api, ProfileDir: a.opts.ProfileDir, UserID: a.opts.UserID})
		t.Cleanup(a.resources.Stop)
		a.library = session.NewLibrary(a.opts.ProfileDir, a.local, a.resources, func(string) {})
		d.Resources, d.Library = a.resources, a.library
		a.scheduleKey = newScheduleKey()
		d.SkillTools = a.sessionSkillTools
		d.ExpertCandidates = a.expertCandidates
	}, access.SessionRead)
	a.resources.OnChanged = func(kind string) {
		if kind == "experts" {
			a.sessions.Resources().Apply(ctx)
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
	r, err := a.sessions.NewSession(ctx, t.TempDir(), map[string]any{"model": "fixture", "mode": "bypassPermissions"}, conn)
	if err != nil {
		t.Fatal(err)
	}
	sid := r["sessionId"].(string)
	seen := map[string]bool{}
	for i, step := range []struct {
		version int32
		want    int
	}{{0, 0}, {1, 1}, {2, 1}, {2, 0}, {3, 0}} {
		phase.Store(int32(i))
		if version.Swap(step.version) != step.version {
			a.resources.RefreshAfterMutation(ctx, []string{"experts"})
		}
		if _, err = a.sessions.Prompt(ctx, sid, []map[string]any{{"type": "text", "text": "请查找：" + queries[i]}}, conn); err != nil {
			t.Fatal(err)
		}
		page, err := a.store.Page(sid, store.PageOptions{})
		if err != nil {
			t.Fatal(err)
		}
		found := false
		for id, c := range page.ToolCalls {
			if seen[id] || c.Name != "ExpertSearch" {
				continue
			}
			seen[id] = true
			var result struct {
				Results []engine.ExpertCandidate
				Total   int
			}
			if c.Output == nil || json.Unmarshal([]byte(*c.Output), &result) != nil || result.Results == nil || result.Total != step.want || len(result.Results) != step.want || step.want == 1 && result.Results[0].ID != "expert-contract" {
				t.Fatalf("阶段 %d，查 %q，预期 %d 项，实际 %v；回执 %v", i, queries[i], step.want, result, c.Output)
			}
			found = true
		}
		if !found {
			t.Fatalf("阶段 %d 没有新的 ExpertSearch 回执", i)
		}
	}
	info, err := a.store.Get(sid)
	if err != nil || info.ExpertID != "" {
		t.Fatalf("搜索改变身份：%v %v", info, err)
	}
}
