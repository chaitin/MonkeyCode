package store

import "testing"

func TestCompactionHistoryOnlyStoresTheResult(t *testing.T) {
	for _, outcome := range []struct{ raw, status string }{{"", ""}, {"failed", "failed"}, {"interrupted", "cancelled"}} {
		t.Run(outcome.raw, func(t *testing.T) {
			f := newHistoryFixture(t)
			f.start("继续")
			f.event("compaction", map[string]any{"kind": "auto", "status": "starting", "before_tokens": 50000})
			for _, message := range f.page(f.store, PageOptions{}).Messages {
				for _, part := range message.Parts {
					if part.Type == "compaction" {
						t.Fatal("开始提示不应保存为完成记录")
					}
				}
			}
			f.event("compaction", map[string]any{"kind": "auto", "status": outcome.raw, "tokens_saved": 41231})
			f.finish()
			f.store.Release("session")
			page := f.page(f.open(), PageOptions{})
			count := 0
			for _, message := range page.Messages {
				for _, part := range message.Parts {
					if part.Type == "compaction" {
						count++
						if part.Status != outcome.status {
							t.Fatalf("status = %q, want %q", part.Status, outcome.status)
						}
					}
				}
			}
			if count != 1 {
				t.Fatalf("压缩结果数量 = %d, want 1", count)
			}
		})
	}
}
