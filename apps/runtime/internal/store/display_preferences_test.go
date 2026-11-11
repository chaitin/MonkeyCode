// [INPUT]: 本机偏好文件及独立的摘要生成和展示开关。
// [OUTPUT]: 验证旧配置默认关闭摘要生成、独立修改、重读持久化及其他偏好不丢失。
// [POS]: 摘要偏好存储回归，不调用模型。
// [PROTOCOL]: 变更时检查 guidelines.md。
package store

import (
	"os"
	"path/filepath"
	"testing"
)

func TestDisplaySummaryPreferencesAreIndependentAndPersistent(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "prefs.json")
	if err := os.WriteFile(path, []byte(`{"display":{"tool_summaries":false},"workspace":{"last_workspace":"/workspace"}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	local := NewLocalConfig(dir, nil, true)
	if got := local.DisplayPreferences(); got.ToolSummaries || got.ToolUseSummaries {
		t.Fatalf("old display preference changed generation default: %+v", got)
	}
	disabled, enabled := false, true
	if _, err := local.SetDisplayPreferences(nil, &disabled); err != nil {
		t.Fatal(err)
	}
	if _, err := local.SetDisplayPreferences(&enabled, nil); err != nil {
		t.Fatal(err)
	}
	restored := NewLocalConfig(dir, nil, true)
	if got := restored.DisplayPreferences(); !got.ToolSummaries || got.ToolUseSummaries {
		t.Fatalf("independent switches not persisted: %+v", got)
	}
	if _, err := restored.SetDisplayPreferences(nil, &enabled); err != nil {
		t.Fatal(err)
	}
	if got := local.DisplayPreferences(); !got.ToolSummaries || !got.ToolUseSummaries {
		t.Fatalf("generation could not be re-enabled: %+v", got)
	}
	prefs, err := local.preferences()
	if err != nil || prefs["workspace"].(map[string]any)["last_workspace"] != "/workspace" {
		t.Fatalf("unrelated preference changed: %+v %v", prefs, err)
	}
}

func TestDisplaySummaryPreferencesDefaultGenerationOffWithoutRewriting(t *testing.T) {
	for _, raw := range []string{`{}`, `{"display":{}}`, `{"display":{"tool_use_summaries":null}}`} {
		t.Run(raw, func(t *testing.T) {
			dir := t.TempDir()
			path := filepath.Join(dir, "prefs.json")
			if err := os.WriteFile(path, []byte(raw), 0o600); err != nil {
				t.Fatal(err)
			}
			got := NewLocalConfig(dir, nil, true).DisplayPreferences()
			if !got.ToolSummaries || got.ToolUseSummaries {
				t.Fatalf("missing default: %+v", got)
			}
			data, err := os.ReadFile(path)
			if err != nil || string(data) != raw {
				t.Fatal("reading defaults rewrote preferences")
			}
		})
	}
}
