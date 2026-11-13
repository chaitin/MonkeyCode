// [INPUT]: 依赖资源偏好变更、本机配置与真实会话存储。
// [OUTPUT]: 验证多选去重、清空、输入校验、克隆隔离，默认库与会话选库的重启恢复。
// [POS]: 独立知识库选择的持久化回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"reflect"
	"testing"
)

func TestKnowledgeSelectionPersistsWithoutConnectorToggle(t *testing.T) {
	const a = "10000000-0000-4000-8000-000000000001"
	const b = "10000000-0000-4000-8000-000000000002"
	previous := ResourcePreferences{Enabled: map[string]bool{}, ToolStates: map[string]map[string]bool{}, ConnectorBindings: map[string]string{}}
	next, err := ChangeResourcePreferences(previous, PreferenceChange{Kind: "knowledge_selection", IDs: []string{a, b, a}})
	if err != nil || !reflect.DeepEqual(next.KnowledgeBaseIDs, []string{a, b}) || len(next.Enabled) != 0 {
		t.Fatal(next, err)
	}
	cloned := next.Clone()
	cloned.KnowledgeBaseIDs[0] = b
	if next.KnowledgeBaseIDs[0] != a {
		t.Fatal("selection aliases a clone")
	}
	root := t.TempDir()
	disk, err := NewStore(root, nil)
	if err != nil {
		t.Fatal(err)
	}
	_, err = disk.Create(&SessionInfo{ID: "knowledge-session", Cwd: t.TempDir(), Mode: "auto", Status: "idle", CreatedAt: "2026-11-13T00:00:00Z", UpdatedAt: "2026-11-13T00:00:00Z"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := disk.SetState("knowledge-session", StatePatch{"resourcePreferences": next}, false); err != nil {
		t.Fatal(err)
	}
	disk.FlushAll()
	reopened, err := NewStore(root, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(reopened.FlushAll)
	info, err := reopened.Get("knowledge-session")
	if err != nil || info.ResourcePreferences == nil || !reflect.DeepEqual(info.ResourcePreferences.KnowledgeBaseIDs, []string{a, b}) {
		t.Fatal(info, err)
	}
	cleared, err := ChangeResourcePreferences(*info.ResourcePreferences, PreferenceChange{Kind: "knowledge_selection", IDs: []string{}})
	if err != nil || len(cleared.KnowledgeBaseIDs) != 0 {
		t.Fatal(cleared, err)
	}
	for _, ids := range [][]string{{"invalid"}, {"../secret"}, make([]string, KnowledgeSelectionLimit+1)} {
		if _, err := ChangeResourcePreferences(previous, PreferenceChange{Kind: "knowledge_selection", IDs: ids}); err == nil {
			t.Fatal("invalid selection accepted")
		}
	}
}

func TestKnowledgeDefaultsPersistAcrossConfigReadsAndRestart(t *testing.T) {
	const a = "10000000-0000-4000-8000-000000000001"
	root := t.TempDir()
	local := NewLocalConfig(root, make([]byte, 32), false)
	preferences := local.ResourcePreferences()
	preferences.KnowledgeBaseIDs = []string{a}
	if _, err := local.SetResourcePreferences(preferences); err != nil {
		t.Fatal(err)
	}
	for _, reopened := range []*LocalConfig{local, NewLocalConfig(root, make([]byte, 32), false)} {
		read := reopened.ResourcePreferences()
		if !reflect.DeepEqual(read.KnowledgeBaseIDs, []string{a}) {
			t.Fatal("default knowledge selection lost on read", read)
		}
		read.Enabled["rule/example"] = true
		if _, err := reopened.SetResourcePreferences(read); err != nil {
			t.Fatal(err)
		}
	}
	cleared := local.ResourcePreferences()
	cleared.KnowledgeBaseIDs = []string{}
	if _, err := local.SetResourcePreferences(cleared); err != nil {
		t.Fatal(err)
	}
	read := NewLocalConfig(root, make([]byte, 32), false).ResourcePreferences()
	if len(read.KnowledgeBaseIDs) != 0 || !read.Enabled["rule/example"] {
		t.Fatal("clearing defaults changed other choices", read)
	}
}
