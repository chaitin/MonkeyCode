package session

import (
	"encoding/json"
	"github.com/chaitin/MonkeyAI/runtime/internal/expertflow"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestOwnedWorkflowCompilesInsideExpert(t *testing.T) {
	profile := t.TempDir()
	l := NewLibrary(profile, store.NewLocalConfig(profile, nil, true), nil, func(string) {})
	dir := t.TempDir()
	md := "---\nname: verify-field\ndescription: 核对字段\n---\n核对负责人"
	if err := os.WriteFile(filepath.Join(dir, "SKILL.md"), []byte(md), 0600); err != nil {
		t.Fatal(err)
	}
	key := "skill/server/123"
	deps := map[string]*CompiledSkill{key: {Path: dir, Version: "v1"}}
	routes, err := expertflow.Parse(`[{"id":"meeting","name":"会后整理","steps":[{"id":"check","name":"核对字段","instructions":"读取原文","skills":["123"],"exits":[{"when":"缺失","to":"check"},{"when":"齐全","to":"completed"}]}]}]`)
	if err != nil {
		t.Fatal(err)
	}
	role, _ := expertflow.Join("测试角色", routes)
	build := func(prompt string) CompiledExpert {
		return l.compileExpert(ExpertDefinition{ID: "meeting", Name: "会议", Prompt: prompt, SkillIDs: []string{key}}, true, false, expertOwnership{Scope: "mine", Origin: "local"}, nil, deps)
	}
	e := build(role)
	if !e.Enabled || len(e.Skills) != 2 {
		t.Fatalf("编译失败：%+v", e)
	}
	raw, err := os.ReadFile(filepath.Join(e.Path, "skills", "owned-flow", "workflow.json"))
	if err != nil {
		t.Fatal(err)
	}
	var v struct {
		Version int
		Routes  []struct {
			Steps []struct {
				Skills      []string
				Transitions struct{ Manual map[string]string }
			}
		}
	}
	if json.Unmarshal(raw, &v) != nil || v.Version != 2 || len(v.Routes) != 1 || len(v.Routes[0].Steps) != 1 {
		t.Fatalf("无原生流程：%s", raw)
	}
	step := v.Routes[0].Steps[0]
	if len(step.Skills) != 1 || step.Skills[0] != "verify-field" || step.Transitions.Manual["缺失"] != "check" {
		t.Fatalf("执行引用或回路错误：%s", raw)
	}
	prompt, _ := os.ReadFile(filepath.Join(e.Path, "agents", "expert.md"))
	if !strings.Contains(string(prompt), e.Skills[1].Name) || strings.Contains(string(prompt), expertflow.Marker) {
		t.Fatal("专家没有绑定原生工作流")
	}
	if other := build("旧角色"); !other.Enabled || len(other.Skills) != 1 || other.Version == e.Version {
		t.Fatal("无流程专家不应带入工作流")
	}
	if _, err := os.Stat(filepath.Join(dir, "workflow.json")); !os.IsNotExist(err) {
		t.Fatal("共享技能被改写")
	}
}
