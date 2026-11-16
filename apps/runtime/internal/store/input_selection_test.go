// [INPUT]: 依赖真实会话事件记录、队列及投影恢复。
// [OUTPUT]: 验证画布引用只跟随已消费消息，保留空引用和会话隔离；runtime 重启不冒充仍在执行。
// [POS]: runtime 输入引用的事实来源回归；不读取设计进程内存。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"fmt"
	"reflect"
	"testing"
)

func TestInputSelectionFollowsConsumedMessages(t *testing.T) {
	f := newHistoryFixture(t)
	message := func(id string) string {
		return fmt.Sprintf("修改文稿\n[画布节点] {\"id\":%q,\"title\":\"文稿\",\"nodeType\":\"text\"}", id)
	}
	check := func(s *Store, id string, want []string) {
		t.Helper()
		got, err := s.InputSelection(id)
		if err != nil || !reflect.DeepEqual(got, want) {
			t.Fatalf("input selection: %v, %v; want %v", got, err, want)
		}
	}
	check(f.store, "session", nil)
	f.start(message("first"))
	check(f.store, "session", []string{"first"})
	got, _ := f.store.InputSelection("session")
	got[0] = "modified-copy"
	check(f.store, "session", []string{"first"})

	// ---- 插话提交和 ACK 不是消费，不得提前替换目标 ----
	f.record("out", "session/steer", map[string]any{"message": message("second")})
	if _, err := f.store.Record("session", EventInput{Direction: "in", RequestMethod: "session/steer", Message: []byte(`{"jsonrpc":"2.0","id":1,"result":{"status":"queued"}}`)}); err != nil {
		t.Fatal(err)
	}
	check(f.store, "session", []string{"first"})
	if _, err := f.store.Record("session", EventInput{Direction: "in", RequestMethod: "session/steer", Message: []byte(`{"jsonrpc":"2.0","id":1,"error":{"code":-32000,"message":"rejected"}}`)}); err != nil {
		t.Fatal(err)
	}
	check(f.store, "session", []string{"first"})
	f.event("user_message", map[string]any{"message": message("second"), "source": "steer"})
	check(f.store, "session", []string{"second"})

	// ---- 空引用有确定含义，不能回退上条消息或其他会话 ----
	f.event("user_message", map[string]any{"message": "只解释方案", "source": "steer"})
	check(f.store, "session", []string{})
	f.create("other")
	check(f.store, "other", nil)
	f.finish()
	check(f.store, "session", nil)
}

func TestInputSelectionRuntimeRestartEndsActiveSelection(t *testing.T) {
	f := newHistoryFixture(t)
	f.start("修改文稿\n" + `[画布节点] {"id":"first","title":"文稿","nodeType":"text"}`)
	f.store.Release("session")
	reopened := f.open()
	got, err := reopened.InputSelection("session")
	if err != nil || got != nil {
		t.Fatalf("runtime restart must not keep the interrupted turn active: %v, %v", got, err)
	}
	page := f.page(reopened, PageOptions{})
	if len(page.Messages) == 0 || page.Messages[0].Parts[0].ID != "first" {
		t.Fatal("input reference was lost from persistent history")
	}
}

func TestInputSelectionWithoutUserMessageIsExplicitlyEmpty(t *testing.T) {
	f := newHistoryFixture(t)
	f.record("in", "turn/started", map[string]any{"source": "notification"})
	got, err := f.store.InputSelection("session")
	if err != nil || got == nil || len(got) != 0 {
		t.Fatalf("autonomous input must not inherit UI selection: %v, %v", got, err)
	}
}
