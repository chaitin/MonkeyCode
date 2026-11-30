package app

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	configsync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
)

func TestChatExpertSearchBundledDesign(t *testing.T) {
	a, auth := configApp(t, access.SessionRead, access.ResourcesManage)
	dir, err := filepath.Abs(filepath.Join("..", "..", "..", "..", "packages", "design-expert"))
	if err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(dir, "bundle.json"))
	if err != nil {
		t.Fatal(err)
	}
	var bundle struct {
		ID       string
		Requires struct {
			Tools   []string `json:"host_tools"`
			Servers []string `json:"agent_mcp_servers"`
		}
	}
	if err := json.Unmarshal(data, &bundle); err != nil {
		t.Fatal(err)
	}
	a.library.SetCapabilityExperts(func() []session.CapabilityExpert {
		return []session.CapabilityExpert{{ID: bundle.ID, Dir: dir, Capability: "design", Tools: bundle.Requires.Tools, Servers: bundle.Requires.Servers}}
	})
	a.library.Refresh()
	if _, err := a.library.Expert(bundle.ID); err != nil {
		t.Fatalf("内置包未装入测试目录：%v", err)
	}
	current := func() error { return nil }
	rows := a.expertCandidates("zh-CN")
	if len(rows) != 1 || rows[0].ID != bundle.ID || rows[0].Name != "设计专家" {
		t.Fatal(rows)
	}
	found := false
	for _, tool := range a.sessionManagementTools() {
		if tool.Name == expertGetTool.Name {
			found = true
		}
		if tool.Name == "expertSearch" || tool.Name == "ExpertFind" || tool.Name == expertFlowTool.Name {
			t.Fatal(tool.Name)
		}
	}
	if !found {
		t.Fatal("没有账号也应能查内置专家")
	}
	api := expertImportRPCBackend(t, a, func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("内置专家不应访问账号接口：%s", r.URL.Path)
		http.NotFound(w, r)
	})
	a.resources = configsync.NewResourceSync(configsync.ResourceOptions{API: api, ProfileDir: a.opts.ProfileDir, UserID: a.opts.UserID})
	t.Cleanup(a.resources.Stop)
	v, err := a.getChatExpert(t.Context(), json.RawMessage(`{"id":"monkeyai-design"}`), "zh-CN", current)
	if err != nil {
		t.Fatal(err)
	}
	row := v.(map[string]any)
	b, _ := json.Marshal(row["skills"])
	if row["name"] != "设计专家" || row["read_only"] != true || !strings.Contains(string(b), "poster-design") {
		t.Fatal(row)
	}
	// 从回执里的编号走「查看」的真实入口，不用账号服务或历史卡片正文。
	w := configHTTP(t, a, auth, "_monkeyai/resources/experts/details", map[string]any{"id": row["id"]})
	var reply struct {
		Result struct {
			Prompt string
			Rules  []session.BundleRule
			Skills []session.ExpertSkill
		}
	}
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &reply) != nil {
		t.Fatalf("读取内置专家失败：%d", w.Code)
	}
	hasRule, hasSkill := false, false
	for _, rule := range reply.Result.Rules {
		if rule.Name == "canvas-contract" && strings.Contains(rule.Content, "# Canvas Contract") {
			hasRule = true
		}
	}
	for _, skill := range reply.Result.Skills {
		if skill.Name == "poster-design" && skill.Description != "" {
			hasSkill = true
		}
	}
	if !strings.Contains(reply.Result.Prompt, "本地无限画布") || !hasRule || !hasSkill {
		t.Fatal("预览未返回包内角色说明、画布规则或海报技能")
	}
	if _, err := a.getChatExpert(t.Context(), json.RawMessage(`{"id":"not-listed"}`), "zh-CN", current); err == nil {
		t.Fatal("未知编号不能绕过可见目录")
	}
	_, err = a.expertWorkflows(t.Context(), expertFlowTool.Name, json.RawMessage(`{"id":"monkeyai-design","revision":"1","route_id":"a","workflow":"null"}`), func(string) error { t.Fatal("内置专家不应触发编辑确认"); return nil }, current)
	if err == nil || !strings.Contains(err.Error(), "只读") {
		t.Fatalf("内置专家必须只读：%v", err)
	}
}

func TestExpertDetailRevocation(t *testing.T) {
	a, _ := configApp(t, access.SessionRead)
	var rev atomic.Int32
	api := expertImportRPCBackend(t, a, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/experts" {
			t.Errorf("不应访问编辑详情：%s", r.URL.Path)
			http.NotFound(w, r)
			return
		}
		v := rev.Load()
		rows := []any{}
		for i := 0; i < 25; i++ {
			if i == 0 && v != 0 {
				continue
			}
			name := "共享专家"
			if i == 1 && v != 0 {
				name = "评审员"
			}
			rows = append(rows, map[string]any{"id": fmt.Sprintf("expert-%02d", i), "name": name, "available": true, "version": "1", "ownership_type": "team"})
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"version": fmt.Sprint(v), "experts": rows})
	})
	a.resources = configsync.NewResourceSync(configsync.ResourceOptions{API: api, ProfileDir: a.opts.ProfileDir, UserID: a.opts.UserID})
	t.Cleanup(a.resources.Stop)
	refresh := func() { a.resources.RefreshAfterMutation(t.Context(), []string{"experts"}) }
	refresh()
	read := func(id string) error {
		raw, _ := json.Marshal(map[string]string{"id": id})
		_, err := a.getChatExpert(t.Context(), raw, "zh-CN", func() error { return nil })
		return err
	}
	if err := read("expert-00"); err != nil {
		t.Fatal(err)
	}
	rev.Add(1)
	refresh()
	if err := read("expert-00"); err == nil {
		t.Fatal("撤权后仍返回详情")
	}
	if err := read("expert-01"); err != nil {
		t.Fatal(err)
	}
	if _, err := a.getChatExpert(t.Context(), json.RawMessage(`{"query":"评审"}`), "zh-CN", func() error { return nil }); err == nil {
		t.Fatal("详情接口不接受关键词")
	}
}
