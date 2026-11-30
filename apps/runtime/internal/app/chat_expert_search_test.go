package app

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	configsync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
)

func TestChatExpertSearchBundledDesign(t *testing.T) {
	a, _ := configApp(t, access.SessionRead)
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
	for _, query := range []string{"设计专家", " DESIGN EXPERT ", "monkeyai-design"} {
		raw, _ := json.Marshal(map[string]string{"query": query})
		v, err := a.searchChatExperts(t.Context(), raw, "zh-CN", current)
		if err != nil {
			t.Fatal(err)
		}
		rows := v.(expertResultPage).Results
		if len(rows) != 1 || rows[0]["id"] != bundle.ID || rows[0]["name"] != "设计专家" || rows[0]["builtin"] != true || rows[0]["read_only"] != true {
			t.Fatalf("%q: %v", query, rows)
		}
	}
	found := false
	for _, tool := range a.sessionManagementTools() {
		if tool.Name == "expertSearch" {
			found = true
		}
		if tool.Name == "ExpertFind" || tool.Name == expertFlowTool.Name {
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
	v, err := a.searchChatExperts(t.Context(), json.RawMessage(`{"id":"monkeyai-design"}`), "zh-CN", current)
	if err != nil {
		t.Fatal(err)
	}
	row := v.(map[string]any)
	b, _ := json.Marshal(row["skills"])
	if row["name"] != "设计专家" || row["read_only"] != true || !strings.Contains(string(b), "poster-design") {
		t.Fatal(row)
	}
	if _, err := a.searchChatExperts(t.Context(), json.RawMessage(`{"id":"not-listed"}`), "zh-CN", current); err == nil {
		t.Fatal("未知编号不能绕过可见目录")
	}
	_, err = a.expertWorkflows(t.Context(), expertFlowTool.Name, json.RawMessage(`{"id":"monkeyai-design","revision":"1","route_id":"a","workflow":"null"}`), func(string) error { t.Fatal("内置专家不应触发编辑确认"); return nil }, current)
	if err == nil || !strings.Contains(err.Error(), "只读") {
		t.Fatalf("内置专家必须只读：%v", err)
	}
}
