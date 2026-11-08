// [INPUT]: 依赖真实引擎错误事件、持久历史与旧检查点恢复。
// [OUTPUT]: 验证错误分类保留原文，实时、重开和升级恢复得到同一份详情，原始事件不变。
// [POS]: store 错误详情回归；覆盖此前只保存原因码的历史。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"bytes"
	"encoding/json"
	"testing"
)

const detailedError = "API error 502 (Bad Gateway): {\"error\":{\"type\":\"invalid_request_error\",\"message\":\"请新建会话后重试。\"}}\n"

func TestErrorPartPreservesOriginalText(t *testing.T) {
	for _, raw := range []string{detailedError, "context deadline exceeded", "unknown provider error"} {
		part := ErrorPart(raw)
		if part == nil || part.Reason != EngineErrorReason(raw) || part.RawError != raw {
			t.Fatalf("lost error source: %#v", part)
		}
	}
	for _, empty := range []any{nil, "", " \n", 12} {
		if part := ErrorPart(empty); part != nil {
			t.Fatalf("created empty error: %#v", part)
		}
	}
}

func TestErrorDetailsSurviveHistoryAndLegacyRecovery(t *testing.T) {
	f := newHistoryFixture(t)
	f.start("hello")
	f.event("error", map[string]any{"error": detailedError})
	check := func(page *HistoryPage) {
		t.Helper()
		count := 0
		for _, message := range page.Messages {
			for _, part := range message.Parts {
				if part.Type != "error" {
					continue
				}
				count++
				if part.Reason != "upstream_rejected" || part.RawError != detailedError {
					t.Fatalf("error details changed: %#v", part)
				}
			}
		}
		if count != 1 {
			t.Fatalf("error count = %d, want 1", count)
		}
	}
	check(f.page(f.store, PageOptions{}))
	f.record("in", "turn/stopped", map[string]any{"stop_reason": "error", "error": detailedError})
	f.store.Release("session")
	reopened := f.open()
	page := f.page(reopened, PageOptions{})
	check(page)
	if page.Session.LastError != "upstream_rejected" || page.Session.LastErrorInTranscript == nil || !*page.Session.LastErrorInTranscript {
		t.Fatal("details changed the error classification or duplicate-banner flag")
	}
	reopened.Release("session")
	events := f.read("events.jsonl")

	// 模拟版本 5 的真实历史：检查点有效、投影只有原因码，升级必须从事件补回原文。
	var meta map[string]any
	if err := json.Unmarshal(f.read("meta.json"), &meta); err != nil {
		t.Fatal(err)
	}
	meta["schema_version"] = 5
	var legacy []byte
	for _, line := range bytes.Split(bytes.TrimSpace(f.read("replay.jsonl")), []byte("\n")) {
		var record ReplayRecord
		if err := json.Unmarshal(line, &record); err != nil {
			t.Fatal(err)
		}
		if record.Message != nil {
			for i := range record.Message.Parts {
				record.Message.Parts[i].RawError = ""
			}
		}
		encoded, err := encodeLine(record)
		if err != nil {
			t.Fatal(err)
		}
		legacy = append(legacy, encoded...)
	}
	f.write("replay.jsonl", legacy)
	meta["replay_bytes"] = len(legacy)
	encoded, err := json.Marshal(meta)
	if err != nil {
		t.Fatal(err)
	}
	f.write("meta.json", encoded)
	check(f.page(f.open(), PageOptions{}))
	if !bytes.Equal(events, f.read("events.jsonl")) {
		t.Fatal("rebuilding changed original events")
	}
}
