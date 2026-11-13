// [INPUT]: 真实发送事件、持久历史和旧检查点。
// [OUTPUT]: 验证两个附件、空和非法附件、文件 URI 保真，以及实时、重开和版本 6 升级后的消息一致。
// [POS]: store 的发送附件回归；不读取附件正文、不改写原始事件。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"bytes"
	"encoding/json"
	"path/filepath"
	"reflect"
	"testing"
)

func TestSentMessageParts(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "报告 #?%.md")
	data := map[string]any{"message": "查看文件", "attachments": []any{
		map[string]any{"path": filename, "size": 42, "isImage": false},
		map[string]any{"path": filepath.Join(t.TempDir(), "README.md")},
		nil, 12, "bad", map[string]any{}, map[string]any{"path": 1}, map[string]any{"path": ""}, map[string]any{"path": "/tmp/bad\x00.md"},
	}}
	parts := SentMessageParts(data)
	if len(parts) != 3 || parts[0].Type != "text" || *parts[0].Text != "查看文件" || parts[1].Name != "报告 #?%.md" || parts[2].Name != "README.md" {
		t.Fatalf("lost message or attachments: %#v", parts)
	}
	if actual, err := FileURLToPath(parts[1].URI); err != nil || actual != filename {
		t.Fatalf("file URI changed filename: %q, %v", actual, err)
	}
	for _, invalid := range []any{nil, "bad", map[string]any{"path": filename}, []any{nil, map[string]any{"path": ""}}} {
		if parts := SentMessageParts(map[string]any{"attachments": invalid}); len(parts) != 0 {
			t.Fatalf("invalid attachments created parts: %#v", parts)
		}
	}
	if parts := SentMessageParts(map[string]any{"attachments": []any{map[string]any{"path": filename}}}); len(parts) != 1 || parts[0].Type != "file" {
		t.Fatal("attachment-only event was discarded")
	}
}

func TestSentAttachmentsSurviveHistoryAndVersion6Recovery(t *testing.T) {
	f := newHistoryFixture(t)
	f.start("生成文件")
	data := map[string]any{"message": "查看文件", "attachments": []any{
		map[string]any{"path": filepath.Join(t.TempDir(), "readme.md"), "size": 1, "isImage": false},
		map[string]any{"path": filepath.Join(f.root, "README.md"), "size": 2, "isImage": false},
	}}
	f.event("send_user_message", data)
	f.event("model_delta", map[string]any{"text": "后续说明"})
	want := append(SentMessageParts(data), textPart("text", "后续说明"))
	check := func(page *HistoryPage) {
		t.Helper()
		var parts []Part
		for _, message := range page.Messages {
			if message.Role == "assistant" {
				parts = append(parts, message.Parts...)
			}
		}
		if !reflect.DeepEqual(parts, want) {
			t.Fatalf("attachment order or contents changed: %#v", parts)
		}
	}
	check(f.page(f.store, PageOptions{}))
	f.record("in", "turn/stopped", map[string]any{"stop_reason": "end_turn"})
	f.store.Release("session")
	reopened := f.open()
	check(f.page(reopened, PageOptions{}))
	reopened.Release("session")
	events := f.read("events.jsonl")
	var meta map[string]any
	if err := json.Unmarshal(f.read("meta.json"), &meta); err != nil {
		t.Fatal(err)
	}
	meta["schema_version"] = 6
	var legacy []byte
	for _, line := range bytes.Split(bytes.TrimSpace(f.read("replay.jsonl")), []byte("\n")) {
		var record ReplayRecord
		if err := json.Unmarshal(line, &record); err != nil {
			t.Fatal(err)
		}
		if record.Message != nil {
			var parts []Part
			for _, part := range record.Message.Parts {
				if part.Type != "file" {
					parts = append(parts, part)
				}
			}
			record.Message.Parts = parts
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
		t.Fatal("rebuilding rewrote original events")
	}
}
