package agentconfig

import (
	"context"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

type scopeKeys string

func (k scopeKeys) Authenticate(context.Context, string, string) (string, error) {
	return string(k), nil
}

func TestScopedGatewaySwitch(t *testing.T) {
	r, user, owner := catalogDatabase(t)
	ctx := t.Context()
	expert, connector := resource.ID(), resource.ID()
	catalogExec(t, r, "INSERT INTO experts(id,ownership_type,owner_user_id,created_by_user_id,name,description,prompt) VALUES($1,'user',$2,$2,'测试专家','','测试')", expert, owner)
	catalogExec(t, r, "INSERT INTO connectors(id,ownership_type,owner_user_id,name,url,authorization_mode) VALUES($1,'user',$2,'连接',$3,'none')", connector, owner, catalogRemote(t))
	catalogExec(t, r, "INSERT INTO expert_connectors(expert_id,connector_id,tool_allowlist) VALUES($1,$2,ARRAY['tool0'])", expert, connector)
	catalogExec(t, r, "INSERT INTO resource_access_grants(resource_type,resource_id,user_id,access_level,granted_by_user_id) VALUES('expert',$1,$2,'read_only',$3)", expert, user, owner)
	out, err := r.Resolve(ctx, user, resource.Object{"expert_id": expert})
	if err != nil {
		t.Fatal(err)
	}
	g := out["connectors"].([]resource.Object)[0]["mcp_gateway"].(resource.Object)
	u, err := url.Parse(g.String("url"))
	if err != nil || u.Query().Get("expert_id") != expert {
		t.Fatal(g)
	}
	router := chi.NewRouter()
	r.mcp.RegisterGateway(router, scopeKeys(user), nil)
	call := func(token, path string, want bool) {
		t.Helper()
		w := httptest.NewRecorder()
		req := httptest.NewRequest("POST", path, strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer test")
		req.Header.Set(resource.ExpertScopeHeader, token)
		router.ServeHTTP(w, req)
		if want != (w.Code == 200 && strings.Contains(w.Body.String(), "tool0")) || strings.Contains(w.Body.String(), "tool1") {
			t.Fatalf("网关响应 %d %s", w.Code, w.Body.String())
		}
	}
	session := resource.ID()
	a, err := resource.SetExpertScope(ctx, r.store.Pool, user, session, expert, 1, "")
	if err != nil {
		t.Fatal(err)
	}
	other, err := resource.SetExpertScope(ctx, r.store.Pool, user, resource.ID(), expert, 1, "")
	if err != nil {
		t.Fatal(err)
	}
	call("", u.Path, false)
	call("", u.RequestURI(), false)
	call(a, u.RequestURI(), true)
	proposal := resource.ID()
	for range 2 {
		got, err := resource.SetExpertScope(ctx, r.store.Pool, user, session, "", 2, proposal)
		if err != nil || got != proposal {
			t.Fatal(got, err)
		}
	}
	if _, err := resource.SetExpertScope(ctx, r.store.Pool, user, session, expert, 1, ""); err == nil {
		t.Fatal("过期版本重新激活")
	}
	call(a, u.RequestURI(), false)
	call(other, u.RequestURI(), true)
	catalogExec(t, r, "DELETE FROM expert_connectors WHERE expert_id=$1", expert)
	call(other, u.RequestURI(), false)
}
