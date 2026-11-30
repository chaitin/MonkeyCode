package app

import (
	"encoding/json"
	"errors"
	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/expertflow"
	configsync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
	"github.com/google/uuid"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
)

func TestExpertFlowEditPreservesOtherRoutes(t *testing.T) {
	a, _ := configApp(t, access.SessionRead)
	id := uuid.NewString()
	var writes atomic.Int32
	route := func(id string) expertflow.Route {
		return expertflow.Route{ID: id, Name: id, Steps: []expertflow.Step{{ID: "check", Name: "检查", Instructions: "旧规则", Exits: []expertflow.Exit{{When: "完成", To: "completed"}}}}}
	}
	first, second := route("meeting"), route("followup")
	original, err := expertflow.Join("角色原文", []expertflow.Route{first, second})
	if err != nil {
		t.Fatal(err)
	}
	api := expertImportRPCBackend(t, a, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/experts/"+id {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("ETag", `"7"`)
		row := map[string]any{"id": id, "name": "会议专家", "prompt": original, "revision": 7, "skill_ids": []string{}, "ownership_type": "user", "user": map[string]string{"id": a.opts.UserID}}
		if r.Method == http.MethodPut {
			writes.Add(1)
			var body map[string]any
			if json.NewDecoder(r.Body).Decode(&body) != nil || len(body) != 2 || r.Header.Get("If-Match") != `"7"` {
				t.Errorf("写入字段或版本错误：%v", body)
			}
			role, items, err := expertflow.Split(body["prompt"].(string))
			if err != nil || role != "角色原文" || len(items) != 2 || items[0].Steps[0].Instructions != "新规则" || items[1].Steps[0].Instructions != "旧规则" {
				t.Errorf("误改其他流程：%v %v", items, err)
			}
		}
		_ = json.NewEncoder(w).Encode(row)
	})
	a.resources = configsync.NewResourceSync(configsync.ResourceOptions{API: api, ProfileDir: a.opts.ProfileDir, UserID: a.opts.UserID})
	t.Cleanup(a.resources.Stop)
	first.Steps[0].Instructions = "新规则"
	flow, _ := json.Marshal(first)
	args := func(rev string) json.RawMessage {
		b, _ := json.Marshal(map[string]string{"id": id, "revision": rev, "workflow": string(flow), "route_id": "meeting"})
		return b
	}
	current := func() error { return nil }
	confirm := func(label string) error {
		if !strings.Contains(label, "旧规则") || !strings.Contains(label, "新规则") {
			t.Fatal("未展示修改前后定义")
		}
		return nil
	}
	if _, err := a.expertWorkflows(t.Context(), expertFlowTool.Name, args("6"), func(string) error { t.Fatal("过期版本不能确认"); return nil }, current); err == nil {
		t.Fatal("未拒绝过期版本")
	}
	if _, err := a.expertWorkflows(t.Context(), expertFlowTool.Name, args("7"), func(s string) error { _ = confirm(s); return errors.New("放弃") }, current); err == nil || writes.Load() != 0 {
		t.Fatal("放弃后不应写入")
	}
	if _, err := a.expertWorkflows(t.Context(), expertFlowTool.Name, args("7"), confirm, current); err != nil || writes.Load() != 1 {
		t.Fatalf("未按确认内容保存：%v", err)
	}
}
