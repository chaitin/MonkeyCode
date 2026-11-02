/**
 * [INPUT]: 依赖能力专家加载器与临时资源包。
 * [OUTPUT]: 验证专家清单、双语名称与简介、引擎清单隔离展示翻译、技能文件及能力依赖约束。
 * [POS]: 能力专家包入口回归；无效依赖必须在发布到资源库前被拒绝。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package session

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func writeFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestLoadCapabilityExpert(t *testing.T) {
	dir := t.TempDir()
	writeFile(t, filepath.Join(dir, "bundle.json"), `{"schema_version":1,"kind":"expert","id":"design","version":"1.2.3","entry":"expert.json","requires":{"host_tools":["canvas_read"],"agent_mcp_servers":["design-tools"]}}`)
	writeFile(t, filepath.Join(dir, "expert.json"), `{"schema_version":1,"id":"design","name":"设计专家","description":"画布","name_i18n":{"zh-CN":"设计专家","en-US":"Design Expert"},"description_i18n":{"zh-CN":"画布","en-US":"Canvas"},"prompt_file":"agents/expert.md","builtin_tools":{"blacklist":["Bash"]},"rules":[{"name":"rule/task","path":"rules/task.md"}],"skills":[{"path":"skills/layout"}]}`)
	writeFile(t, filepath.Join(dir, "agents/expert.md"), "你是设计专家。")
	writeFile(t, filepath.Join(dir, "rules/task.md"), "# 任务")
	writeFile(t, filepath.Join(dir, "skills/layout/SKILL.md"), "---\nname: layout\ndescription: 排版\n---\n\n# 排版\n")
	source := CapabilityExpert{ID: "design", Dir: dir, Capability: "design", Tools: []string{"canvas_read", "canvas_write"}, Servers: []string{"design-tools"}}
	loaded, err := loadCapabilityExpert(source)
	if err != nil {
		t.Fatalf("load: %v", err)
	}
	if loaded.definition.Prompt != "你是设计专家。" || loaded.definition.Description != "画布" || len(loaded.skills) != 1 || loaded.skills[0].ID != "builtin/layout" {
		t.Fatalf("unexpected definition: %+v skills %+v", loaded.definition, loaded.skills)
	}
	if loaded.definition.NameI18n["zh-CN"] != "设计专家" || loaded.definition.NameI18n["en-US"] != "Design Expert" || loaded.definition.DescriptionI18n["zh-CN"] != "画布" || loaded.definition.DescriptionI18n["en-US"] != "Canvas" {
		t.Fatalf("translations lost: %+v", loaded.definition)
	}
	if len(loaded.definition.BuiltinTools.Blacklist) != 1 || len(loaded.files) != 5 {
		t.Fatalf("unexpected files or tools: %d files", len(loaded.files))
	}
	manifestPath := filepath.Join(dir, "expert.json")
	sourceManifest, err := os.ReadFile(manifestPath)
	if err != nil {
		t.Fatal(err)
	}
	var expected map[string]any
	if err := json.Unmarshal(sourceManifest, &expected); err != nil {
		t.Fatal(err)
	}
	delete(expected, "name_i18n")
	delete(expected, "description_i18n")
	for _, file := range loaded.files {
		if file.name != "expert.json" {
			continue
		}
		var execution map[string]any
		if err := json.Unmarshal(file.data, &execution); err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(execution, expected) {
			t.Fatalf("engine manifest must omit only display translations: %+v", execution)
		}
	}
	unchanged, err := os.ReadFile(manifestPath)
	if err != nil || string(unchanged) != string(sourceManifest) {
		t.Fatalf("source manifest changed: %v", err)
	}
	// 包里声明的服务这项能力不提供：拒绝
	source.Servers = []string{"other"}
	if _, err := loadCapabilityExpert(source); err == nil || err.Error() != "capability_expert_requirements" {
		t.Fatalf("expected requirements error, got %v", err)
	}
	// 连接器依赖不允许
	writeFile(t, filepath.Join(dir, "expert.json"), `{"schema_version":1,"id":"design","name":"设计专家","prompt_file":"agents/expert.md","connector_providers":[{"identifier":"x"}]}`)
	source.Servers = []string{"design-tools"}
	if _, err := loadCapabilityExpert(source); err == nil || err.Error() != "capability_expert_connector" {
		t.Fatalf("expected connector error, got %v", err)
	}
}
