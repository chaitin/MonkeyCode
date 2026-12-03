package stats

import (
	"encoding/json"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/memberscope"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestStatisticsGroupScope(t *testing.T) {
	s, user, _ := fixture(t)
	parent, child, other, empty := resource.ID(), resource.ID(), resource.ID(), resource.ID()
	exec(t, s, "INSERT INTO groups(id,parent_id,name) VALUES($1,NULL,'主管组'),($2,$1,'子组'),($3,NULL,'无权组'),($4,$1,'空组')", parent, child, other, empty)
	exec(t, s, "INSERT INTO group_users(group_id,user_id,assigned_by_user_id,is_supervisor) VALUES($1,$4,$4,true),($2,$4,$4,false),($3,$4,$4,false)", parent, child, other, user)
	scope := memberscope.Managed(user, []string{user})
	r := chi.NewRouter()
	s.RegisterAdmin(r, func(p string, h memberscope.Handler) {
		r.Get(p, func(w http.ResponseWriter, r *http.Request) { h(w, r, scope) })
	})
	call := func(path string, status int) resource.Object {
		t.Helper()
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		if w.Code != status {
			t.Fatalf("响应码 %d，期望 %d", w.Code, status)
		}
		var obj resource.Object
		if err := json.Unmarshal(w.Body.Bytes(), &obj); err != nil {
			t.Fatal(err)
		}
		return obj
	}
	groups := func(n int) {
		t.Helper()
		if len(call("/statistics/groups", 200)["items"].([]any)) != n {
			t.Fatal("可选组范围错误")
		}
	}
	groups(3)
	filtered := membersOverviewPath + "?scope_group_id="
	number(t, call(filtered+parent, 200), "total_members", 1)
	number(t, call(filtered+child, 200), "total_members", 1)
	number(t, call(filtered+empty, 200), "total_members", 0)
	call(filtered+other, 404)
	call("/statistics/session-reporting/resources?group_id="+other, 404)
	call(membersOverviewPath+"?scope_group_id=%ZZ", 400)
	member := call("/statistics/session-reporting/members/"+user, 200)["member"].(map[string]any)
	if len(member["groups"].([]any)) != 2 {
		t.Fatal("成员详情应仅列出授权组")
	}
	call(filtered+resource.ID(), 404)
	call(filtered+child+"&scope_group_id="+parent, 400)
	exec(t, s, "UPDATE group_users SET removed_at=now() WHERE group_id=$1 AND is_supervisor", parent)
	groups(0)
	call(filtered+child, 404)
	scope = memberscope.All()
	number(t, call(filtered+other, 200), "total_members", 1)
	exec(t, s, "UPDATE groups SET deleted_at=now() WHERE id=$1", other)
	call(filtered+other, 404)
}
