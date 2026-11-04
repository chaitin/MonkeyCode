// [INPUT]: 真实本机偏好文件。
// [OUTPUT]: 验证默认目标预算的持久保存、清除、非法值与读取失败。
// [POS]: 新目标预算存储回归，不连接模型。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"os"
	"path/filepath"
	"testing"
)

func TestGoalPreferencesPersistAndClearWithoutChangingOtherSettings(t *testing.T) {
	dir := t.TempDir()
	local := NewLocalConfig(dir, nil, true)
	initial, err := local.GoalPreferences()
	if err != nil || initial.DefaultTokenBudget != nil {
		t.Fatalf("unexpected default: %+v %v", initial, err)
	}
	disabled := false
	if _, err := local.SetDisplayPreferences(&disabled); err != nil {
		t.Fatal(err)
	}
	budget := int64(50_000)
	if _, err := local.SetGoalPreferences(&budget); err != nil {
		t.Fatal(err)
	}
	restored := NewLocalConfig(dir, nil, true)
	got, err := restored.GoalPreferences()
	if err != nil || got.DefaultTokenBudget == nil || *got.DefaultTokenBudget != budget {
		t.Fatalf("budget was not persisted: %+v %v", got, err)
	}
	for _, invalid := range []int64{0, -1, 9_007_199_254_740_992} {
		if _, err := local.SetGoalPreferences(&invalid); err == nil {
			t.Fatalf("accepted invalid budget %d", invalid)
		}
	}
	if _, err := local.SetGoalPreferences(nil); err != nil {
		t.Fatal(err)
	}
	got, err = restored.GoalPreferences()
	if err != nil || got.DefaultTokenBudget != nil || restored.DisplayPreferences().ToolSummaries {
		t.Fatalf("clearing budget changed other preferences: %+v %v", got, err)
	}
}

func TestGoalPreferencesDoNotTreatCorruptDataAsUnlimited(t *testing.T) {
	dir := t.TempDir()
	local := NewLocalConfig(dir, nil, true)
	for _, raw := range []string{`{`, `{"goals":{"default_token_budget":0}}`, `{"goals":{"default_token_budget":1.5}}`, `{"goals":{"default_token_budget":"50000"}}`} {
		if err := os.WriteFile(filepath.Join(dir, "prefs.json"), []byte(raw), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, err := local.GoalPreferences(); err == nil {
			t.Fatalf("invalid preferences became unlimited: %s", raw)
		}
	}
}
