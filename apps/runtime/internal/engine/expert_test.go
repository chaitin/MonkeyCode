// [INPUT]: 依赖真实资源缓存与跨执行器的修订/状态版本。
// [OUTPUT]: 验证新执行器的小状态版本取代旧快照，并拒绝迟到旧角色和旧状态。
// [POS]: 专家切换的缓存排序回归；不启动引擎。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package engine

import "testing"

func TestExpertResourceCacheUsesRevisionBeforeStateVersion(t *testing.T) {
	e := &OhMyAgent{snapshots: map[string]*ResourceSnapshot{}}
	previous := e.rememberResources("task", &ResourceSnapshot{Revision: 10, StateVersion: 100})
	current := e.rememberResources("task", &ResourceSnapshot{Revision: 11, StateVersion: 1})
	if current == previous || current.Revision != 11 {
		t.Fatal("new executor retained old resources")
	}
	if e.rememberResources("task", &ResourceSnapshot{Revision: 10, StateVersion: 200}) != current {
		t.Fatal("late old executor replaced current resources")
	}
	current = e.rememberResources("task", &ResourceSnapshot{Revision: 11, StateVersion: 2})
	if current.StateVersion != 2 {
		t.Fatal("same executor update lost")
	}
	if e.rememberResources("task", &ResourceSnapshot{Revision: 11, StateVersion: 1}) != current {
		t.Fatal("old executor state replaced newer snapshot")
	}
}
