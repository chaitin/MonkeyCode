// [INPUT]: 依赖真实事件投影、历史读取与 JSON 消息契约。
// [OUTPUT]: 验证重开后的成功详情保留 false，跳过和停止不携带成功规模。
// [POS]: 压缩详情的持久化回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"encoding/json"
	"reflect"
	"testing"
)

func TestCompactionDetailsSurviveHistoryReload(t *testing.T) {
	for _, outcome := range []struct{ raw, status string }{
		{"completed", ""}, {"skipped", "skipped"}, {"failed", "failed"}, {"interrupted", "cancelled"},
	} {
		t.Run(outcome.raw, func(t *testing.T) {
			f := newHistoryFixture(t)
			f.start("继续")
			f.event("compaction", map[string]any{
				"kind": "auto", "status": outcome.raw, "tokens_saved": 40000,
				"before_tokens": 110000, "after_tokens": 70000, "trigger_tokens": 102400,
				"target_tokens": 60000, "target_reached": false,
			})
			f.finish()
			f.store.Release("session")
			want := map[string]any{"type": "compaction", "kind": "auto"}
			if outcome.status != "" {
				want["status"] = outcome.status
			} else {
				for key, value := range map[string]any{
					"tokensSaved": float64(40000), "beforeTokens": float64(110000), "afterTokens": float64(70000),
					"triggerTokens": float64(102400), "targetTokens": float64(60000), "targetReached": false,
				} {
					want[key] = value
				}
			}
			count := 0
			for _, message := range f.page(f.open(), PageOptions{}).Messages {
				for _, part := range message.Parts {
					if part.Type != "compaction" {
						continue
					}
					count++
					data, err := json.Marshal(part)
					if err != nil {
						t.Fatal(err)
					}
					var got map[string]any
					if err := json.Unmarshal(data, &got); err != nil {
						t.Fatal(err)
					}
					if !reflect.DeepEqual(got, want) {
						t.Fatalf("reloaded compaction = %#v, want %#v", got, want)
					}
				}
			}
			if count != 1 {
				t.Fatalf("compaction count = %d, want 1", count)
			}
		})
	}
}
