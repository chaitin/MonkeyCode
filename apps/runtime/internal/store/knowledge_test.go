// [INPUT]: 依赖资源偏好变更与真实会话存储。
// [OUTPUT]: 验证多选去重、清空、输入校验、克隆隔离与重启后恢复。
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
