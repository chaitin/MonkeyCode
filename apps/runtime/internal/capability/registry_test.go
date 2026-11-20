// [INPUT]: 依赖能力注册、重置结果与变更订阅。
// [OUTPUT]: 验证在线观察者收到失败和恢复，旧重置回执不能覆盖新注册。
// [POS]: 注册表的恢复与通知时序回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package capability

import (
	"slices"
	"testing"
)

func TestResetFailureBelongsToOneRegistration(t *testing.T) {
	registry := NewRegistry()
	manifest := &Manifest{ID: "design", Version: "1"}
	var failed []bool
	registry.OnChanged(func() {
		failed = append(failed, registry.Get("design").ResetFailed)
		if registry.Revision() != int64(len(failed)) {
			t.Fatal("notification revision did not advance")
		}
	})
	register := func() {
		t.Helper()
		if err := registry.Register(manifest, nil); err != nil {
			t.Fatal(err)
		}
	}
	register()
	previous := registry.Get("design")
	registry.SetResetFailed(previous, true)
	register()
	registry.SetResetFailed(previous, true)
	register()
	if !slices.Equal(failed, []bool{false, true, false}) {
		t.Fatalf("observer saw reset failures %v", failed)
	}
}
