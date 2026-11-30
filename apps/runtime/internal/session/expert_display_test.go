// [INPUT]: 依赖专家展示投影、真实管理器与隔离引擎请求记录。
// [OUTPUT]: 验证界面同源回退、中文创建、英文热更新、恢复和切换，输出语言同源下发，原始提示词与专家标识不变。
// [POS]: 客户端展示到引擎专家标签的回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
)

func TestLocalizedExpertTextMatchesClientFallback(t *testing.T) {
	for _, test := range []struct {
		name, language string
		values         controlplane.Localized
		want           string
	}{
		{"exact", "ZH-cn", controlplane.Localized{"zh-CN": "设计专家", "en-US": "Design Expert"}, "设计专家"},
		{"plain first", "zh-TW", controlplane.Localized{"zh": "通用中文", "zh-CN": "简体中文"}, "通用中文"},
		{"family", "en-GB", controlplane.Localized{"en-US": "Design Expert", "zh-CN": "设计专家"}, "Design Expert"},
		{"blank exact", "zh-CN", controlplane.Localized{"zh-CN": "  ", "zh-TW": "設計專家"}, "設計專家"},
		{"no cross language", "ja-JP", controlplane.Localized{"zh-CN": "设计专家", "en-US": "Design Expert"}, "fallback"},
		{"legacy", "", nil, "fallback"},
	} {
		t.Run(test.name, func(t *testing.T) {
			if got := LocalizedExpertText(test.values, test.language, "fallback"); got != test.want {
				t.Fatalf("got %q want %q", got, test.want)
			}
		})
	}
	expert := &CompiledExpert{Definition: ExpertDefinition{
		ID: "design", Name: "Raw Name", Description: "Raw Description", Prompt: "ORIGINAL_PROMPT",
		NameI18n: controlplane.Localized{"zh-CN": "设计专家"}, DescriptionI18n: controlplane.Localized{"zh-CN": "设计职责"},
	}}
	before, _ := json.Marshal(expert)
	display := expertDisplay(expert, "zh-CN")
	if display.ID != "design" || display.Name != "设计专家" || display.Description != "设计职责" {
		t.Fatalf("wrong display: %+v", display)
	}
	after, _ := json.Marshal(expert)
	if string(before) != string(after) || expertDisplay(nil, "zh-CN") != nil {
		t.Fatal("source definition or ordinary role changed")
	}
}

func TestExpertDisplayReachesCreationUpdateRestoreAndSwitch(t *testing.T) {
	capture := filepath.Join(t.TempDir(), "expert-display.jsonl")
	t.Setenv("MONKEYAI_TEST_IDENTITY_LOG", capture)
	m, _ := resourcesManager(t, &connectorSource{})
	dir := t.TempDir()
	writeFile(t, filepath.Join(dir, "bundle.json"), `{"schema_version":1,"kind":"expert","id":"localized","version":"1.0.0","entry":"expert.json","requires":{"host_tools":[],"agent_mcp_servers":[]}}`)
	writeFile(t, filepath.Join(dir, "expert.json"), `{"schema_version":1,"id":"localized","name":"Raw Design Expert","description":"Raw Description","name_i18n":{"zh-CN":"设计专家","en-US":"Design Expert"},"description_i18n":{"zh-CN":"设计职责","en-US":"Design responsibilities"},"prompt_file":"prompt.md","builtin_tools":{},"rules":[],"skills":[]}`)
	writeFile(t, filepath.Join(dir, "prompt.md"), "ORIGINAL_PROMPT")
	m.resources.library().SetCapabilityExperts(func() []CapabilityExpert {
		return []CapabilityExpert{{ID: "localized", Dir: dir, Capability: "fixture"}}
	})
	m.resources.RefreshCatalogs()
	newClient := func() Client {
		client, transport := testClient(t, m.deps.Clients, nil)
		go func() {
			for {
				select {
				case <-transport.outgoing:
				case <-transport.closed:
					return
				}
			}
		}()
		return client
	}
	client := newClient()
	m.deps.Clients.SetLanguage(client, "zh-CN")
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	created, err := m.NewSession(ctx, t.TempDir(), map[string]any{"model": "fixture", "profile": "localized"}, client)
	if err != nil {
		t.Fatal(err)
	}
	id := created["sessionId"].(string)
	live := m.Find(id)
	readConfigs := func() []engine.ResourceConfig {
		t.Helper()
		data, err := os.ReadFile(capture)
		if err != nil {
			t.Fatal(err)
		}
		var configs []engine.ResourceConfig
		for _, line := range strings.Split(strings.TrimSpace(string(data)), "\n") {
			var config engine.ResourceConfig
			if err := json.Unmarshal([]byte(line), &config); err != nil {
				t.Fatal(err)
			}
			configs = append(configs, config)
		}
		return configs
	}
	assertDisplay := func(name, description, language string) engine.ResourceConfig {
		t.Helper()
		configs := readConfigs()
		last := configs[len(configs)-1]
		if last.ResponseLanguage != language {
			t.Fatalf("response language = %q want %q", last.ResponseLanguage, language)
		}
		want := &engine.ExpertDisplay{ID: "localized", Name: name, Description: description}
		if !reflect.DeepEqual(last.ExpertDisplay, want) {
			t.Fatalf("display = %+v want %+v", last.ExpertDisplay, want)
		}
		return last
	}
	first := assertDisplay("设计专家", "设计职责", "zh-CN")
	m.deps.Clients.SetLanguage(client, "en-US")
	if err := m.ensureActive(ctx, live); err != nil {
		t.Fatal(err)
	}
	english := assertDisplay("Design Expert", "Design responsibilities", "en-US")
	if english.Revision <= first.Revision {
		t.Fatal("language-only update did not advance revision")
	}
	count := len(readConfigs())
	if err := m.ensureActive(ctx, live); err != nil {
		t.Fatal(err)
	}
	if len(readConfigs()) != count {
		t.Fatal("unchanged language caused duplicate update")
	}
	if err := m.CloseSession(ctx, id); err != nil {
		t.Fatal(err)
	}
	m.deps.Clients.SetLanguage(client, "zh-CN")
	if _, err := m.LoadSession(ctx, id, client); err != nil {
		t.Fatal(err)
	}
	assertDisplay("设计专家", "设计职责", "zh-CN")
	if _, err := m.SetExpert(ctx, id, "", client, nil); err != nil {
		t.Fatal(err)
	}
	configs := readConfigs()
	if configs[len(configs)-1].ResponseLanguage != "zh-CN" {
		t.Fatal("ordinary mode lost response language")
	}
	if configs[len(configs)-1].ExpertDisplay != nil {
		t.Fatal("ordinary mode retained expert labels")
	}
	if _, err := m.SetExpert(ctx, id, "localized", client, nil); err != nil {
		t.Fatal(err)
	}
	assertDisplay("设计专家", "设计职责", "zh-CN")
	other := newClient()
	m.deps.Clients.SetLanguage(other, "en-US")
	if _, err := m.SetExpert(ctx, id, "localized", other, nil); err != nil {
		t.Fatal(err)
	}
	assertDisplay("Design Expert", "Design responsibilities", "en-US")
	expert, err := m.resources.library().Expert("localized")
	if err != nil || expert.Definition.Prompt != "ORIGINAL_PROMPT" || expert.Definition.Name != "Raw Design Expert" {
		t.Fatalf("original expert definition changed: %+v %v", expert, err)
	}
}
