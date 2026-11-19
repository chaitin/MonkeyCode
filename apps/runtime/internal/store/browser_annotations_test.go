// [INPUT]: 真实草稿、队列校验、日志信封和历史重建。
// [OUTPUT]: 验证批注固定版本、稳定编号与 app 元数据不会进入引擎原始消息。
// [POS]: 截图批注持久化边界回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"bytes"
	"encoding/json"
	"os"
	"reflect"
	"strings"
	"testing"
)

func sampleBrowserAnnotation() *BrowserAnnotation {
	return &BrowserAnnotation{Version: 1, ID: "capture-1", URL: "file:///page.html", Title: "示例", CapturedAt: 1000, Width: 100, Height: 80, BaseURI: "file:///private/base.png", Items: []BrowserAnnotationItem{
		{ID: "note-1", Number: 1, Text: "标题加粗", Rect: BrowserAnnotationRect{X: .1, Y: .2, Width: .4, Height: .2}},
		{ID: "note-3", Number: 3, Text: "按钮改成深蓝\n保留白字", Rect: BrowserAnnotationRect{X: .6, Y: .7, Width: .2, Height: .1}},
	}}
}
func TestBrowserAnnotationValidationAndDraftRoundtrip(t *testing.T) {
	a := sampleBrowserAnnotation()
	raw, _ := json.Marshal(a)
	if _, err := ParseBrowserAnnotation(raw); err != nil {
		t.Fatal(err)
	}
	for _, patch := range []string{strings.Replace(string(raw), "\"number\":3", "\"number\":1", 1), strings.Replace(string(raw), "\"width\":100", "\"width\":8193", 1), strings.TrimSuffix(string(raw), "}") + ",\"selector\":\"#secret\"}"} {
		if _, err := ParseBrowserAnnotation([]byte(patch)); err == nil {
			t.Fatal("accepted invalid annotation")
		}
	}
	var file any
	encoded, _ := json.Marshal(map[string]any{"name": "marked.png", "uri": "file:///marked.png", "browserAnnotation": a})
	_ = json.Unmarshal(encoded, &file)
	draft, valid := validateDraft(RawDraft{Text: "", Files: []any{file}})
	if !valid || !reflect.DeepEqual(draft.Files[0].BrowserAnnotation, a) {
		t.Fatalf("draft lost annotation: %+v", draft)
	}
}
func TestBrowserAnnotationSnapshotSurvivesHistoryRebuild(t *testing.T) {
	f := newHistoryFixture(t)
	annotation := sampleBrowserAnnotation()
	file := QueuedAttachment{Name: "批注.png", Path: ".monkeyai/uploads/attachment-x/marked.png", IsImage: true, BrowserAnnotation: annotation}
	snapshot := AnnotationInputSnapshot(QueuedMessage{Text: "只修改按钮", Attachments: []QueuedAttachment{file}})
	prompt := "只修改按钮\n" + annotation.Prompt() + "\n[图片] " + file.Path + "\t\"批注.png\""
	record := func(direction, method string, params map[string]any) {
		raw, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
		if _, err := f.store.Record("session", EventInput{Direction: direction, Message: raw, InputSnapshot: snapshot}); err != nil {
			t.Fatal(err)
		}
	}
	record("out", "session/sendMessage", map[string]any{"session_id": "session", "message": prompt})
	f.event("model_delta", map[string]any{"text": "收到"})
	record("in", "event/stream", map[string]any{"session_id": "session", "type": "user_message", "data": map[string]any{"source": "steer", "message": prompt}})
	f.finish()
	verify := func(s *Store) {
		count := 0
		for _, message := range f.page(s, PageOptions{}).Messages {
			if message.Role == "user" {
				count++
				if len(message.Parts) != 2 || *message.Parts[0].Text != "只修改按钮" || !reflect.DeepEqual(message.Parts[1].BrowserAnnotation, annotation) {
					t.Fatalf("snapshot lost: %+v", message)
				}
			}
		}
		if count != 2 {
			t.Fatalf("wrong user count: %d", count)
		}
	}
	verify(f.store)
	f.store.Release("session")
	if err := os.Remove(f.path("replay.jsonl")); err != nil {
		t.Fatal(err)
	}
	verify(f.open())
	for _, line := range bytes.Split(f.read("events.jsonl"), []byte("\n")) {
		if len(line) == 0 {
			continue
		}
		var event Event
		if err := json.Unmarshal(line, &event); err != nil {
			t.Fatal(err)
		}
		if bytes.Contains(event.Message, []byte("baseUri")) || bytes.Contains(event.Message, []byte("rect")) {
			t.Fatal("UI metadata leaked into engine message")
		}
	}
}
