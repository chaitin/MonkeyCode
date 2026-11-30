// [INPUT]: 依赖隔离事件日志、存储检查点与 Go 基准测试。
// [OUTPUT]: 对比短轮次和长轮次的活动时间恢复耗时与内存分配。
// [POS]: 活动时间读取的性能回归；未完成轮次长度不应放大列表读取开销。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"bufio"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func BenchmarkPendingActivityLookup(b *testing.B) {
	for _, records := range []int{4, 2048} {
		b.Run(fmt.Sprintf("records=%d", records), func(b *testing.B) {
			path := filepath.Join(b.TempDir(), "events.jsonl")
			file, err := os.Create(path)
			if err != nil {
				b.Fatal(err)
			}
			defer file.Close()
			writer := bufio.NewWriter(file)
			body := strings.Repeat("x", 16*1024)
			for seq := 1; seq <= records; seq++ {
				if _, err := fmt.Fprintf(writer, `{"version":1,"seq":%d,"at":%q,"direction":"in","message":{"jsonrpc":"2.0","method":"event/stream","params":{"session_id":"session","type":"model_delta","data":{"text":%q}}}}`+"\n", seq, activityAt, body); err != nil {
					b.Fatal(err)
				}
			}
			if _, err := fmt.Fprintf(writer, `{"version":1,"seq":%d,"at":%q,"direction":"in","requestMethod":"session/destroy","message":{"jsonrpc":"2.0","id":2,"result":{}}}`+"\n", records+1, destroyResponseAt); err != nil {
				b.Fatal(err)
			}
			if err := writer.Flush(); err != nil {
				b.Fatal(err)
			}
			last, applied, offset := int64(records+1), int64(0), int64(0)
			saved := &savedMeta{SessionInfo: SessionInfo{ID: "session", CreatedAt: "2026-09-08T00:00:00Z", UpdatedAt: destroyResponseAt}, LastEventSeq: &last, ReplayAppliedSeq: &applied, EventsOffset: &offset}
			b.ReportAllocs()
			b.ResetTimer()
			for range b.N {
				at, err := savedActivityAt(path, saved, listActivityBytes)
				if err != nil || at != activityAt {
					b.Fatalf("activity=%s, err=%v", at, err)
				}
			}
		})
	}
}
