// [INPUT]: 依赖真实引擎事件翻译。
// [OUTPUT]: 验证压缩规模与目标结果完整通知客户端，跳过不误报成功。
// [POS]: 压缩详情的实时协议回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"reflect"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
)

func TestCompactionNotificationsPreserveDetails(t *testing.T) {
	for _, status := range []string{"completed", "skipped"} {
		t.Run(status, func(t *testing.T) {
			result := translateEngineEvent(&engine.Event{Type: "compaction", Data: map[string]any{
				"kind": "auto", "status": status, "tokens_saved": 40000,
				"before_tokens": 110000, "after_tokens": 70000, "trigger_tokens": 102400,
				"target_tokens": 60000, "target_reached": false,
			}}, &eventSession{}, nil)
			if len(result.Updates) != 1 || result.Updates[0]["status"] != status {
				t.Fatalf("updates = %#v, want status %q", result.Updates, status)
			}
			want := map[string]any{"kind": "auto"}
			if status == "completed" {
				for key, value := range map[string]any{
					"tokensSaved": int64(40000), "beforeTokens": int64(110000), "afterTokens": int64(70000),
					"triggerTokens": int64(102400), "targetTokens": int64(60000), "targetReached": false,
				} {
					want[key] = value
				}
			}
			if got := result.Updates[0]["_meta"]; !reflect.DeepEqual(got, want) {
				t.Fatalf("compaction metadata = %#v, want %#v", got, want)
			}
		})
	}
}
