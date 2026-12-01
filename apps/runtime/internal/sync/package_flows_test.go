package sync

import (
	"os"
	"path/filepath"
	"testing"
)

func TestPackageFlowSourceNeverSubstitutesAnotherVersion(t *testing.T) {
	visible := AgentSkill{ID: "shared", Name: "核对", PackageSHA256: "current"}
	pinned := visible
	pinned.PackageSHA256 = "pinned"
	r := &ResourceSync{skillSources: map[string]AgentSkill{"shared": visible}, experts: []ServerExpert{{ResourceRow: ResourceRow{ID: "expert", Scope: "mine"}, Available: true, Manifest: &ExpertManifest{Skills: []AgentSkill{pinned}}}}}
	if s, ok := r.flowSource("expert", "shared"); !ok || s.PackageSHA256 != "pinned" || s.ExpertID != "expert" {
		t.Fatal(s)
	}
	if s, ok := r.flowSource("", "shared"); !ok || s.PackageSHA256 != "current" || s.ExpertID != "" {
		t.Fatal(s)
	}
	if _, ok := r.flowSource("another-expert", "shared"); ok {
		t.Fatal("不能回退到同名全局包")
	}
}

func TestReadPackageFlowStates(t *testing.T) {
	base := t.TempDir()
	dir := filepath.Join(base, "pkg")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if _, s := readPackageFlows(base, dir); s != "none" {
		t.Fatal(s)
	}
	file := filepath.Join(dir, "workflow.json")
	if err := os.WriteFile(file, []byte(`{"version":9}`), 0600); err != nil {
		t.Fatal(err)
	}
	if _, s := readPackageFlows(base, dir); s != "unsupported" {
		t.Fatal(s)
	}
	if err := os.WriteFile(file, make([]byte, 128*1024+1), 0600); err != nil {
		t.Fatal(err)
	}
	if _, s := readPackageFlows(base, dir); s != "too_large" {
		t.Fatal(s)
	}
	if err := os.Remove(file); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(t.TempDir(), "private"), file); err != nil {
		t.Skip("本机不支持符号链接")
	}
	if _, s := readPackageFlows(base, dir); s != "unavailable" {
		t.Fatal(s)
	}
}
