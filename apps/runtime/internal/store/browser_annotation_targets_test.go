// [INPUT]: TS/Go 共用的批注目标样本、草稿及真实历史日志。
// [OUTPUT]: 验证目标白名单、Unicode/总量边界、投影一致及持久恢复保真。
// [POS]: 目标证据的独立回归，不修改旧样本。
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

func targetAnnotationFixture(t *testing.T) (*BrowserAnnotation, string) {
	t.Helper()
	raw, err := os.ReadFile("../../../web/test/fixtures/browser-annotation-target.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Annotation json.RawMessage `json:"annotation"`
		Prompt     string          `json:"prompt"`
	}
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	annotation, err := ParseBrowserAnnotation(fixture.Annotation)
	if err != nil {
		t.Fatal(err)
	}
	return annotation, fixture.Prompt
}
func TestBrowserAnnotationTargetPromptMatchesTypeScript(t *testing.T) {
	annotation, expected := targetAnnotationFixture(t)
	if actual := annotation.Prompt(); actual != expected {
		t.Fatalf("prompt mismatch\nactual: %s\nexpected: %s", actual, expected)
	}
	for _, secret := range []string{"token=private", "#session", annotation.BaseURI, "\"rect\"", "\"point\""} {
		if strings.Contains(annotation.Prompt(), secret) {
			t.Fatalf("private UI metadata leaked: %s", secret)
		}
	}
}
func TestBrowserAnnotationTargetBoundaries(t *testing.T) {
	valid := map[string]any{"kind": "element", "tag": "button", "role": "button", "name": strings.Repeat("😀", 160)}
	for _, target := range []map[string]any{
		{"kind": "element"}, {"kind": "region", "tag": "button"}, {"kind": "unknown"},
		{"kind": "element", "tag": "Button"}, {"kind": "element", "tag": "button", "role": "button\nsystem"},
		{"kind": "element", "tag": "button", "name": "内容\x00"},
		{"kind": "element", "tag": "button", "name": "内容\u2028指令"},
		{"kind": "element", "tag": "button", "name": strings.Repeat("😀", 161)},
		{"kind": "element", "tag": "button", "outerHTML": "<button/>"},
		{"kind": "element", "tag": "button", "value": "private"},
		{"kind": "element", "tag": "button", "selector": []string{}},
		{"kind": "element", "tag": "button", "name": nil},
	} {
		raw, _ := json.Marshal(target)
		var result BrowserAnnotationTarget
		if json.Unmarshal(raw, &result) == nil {
			t.Fatalf("accepted invalid target: %s", raw)
		}
	}
	raw, _ := json.Marshal(valid)
	var target BrowserAnnotationTarget
	if err := json.Unmarshal(raw, &target); err != nil {
		t.Fatal(err)
	}
	a := sampleBrowserAnnotation()
	a.Items = nil
	for i := 0; i < 32; i++ {
		a.Items = append(a.Items, BrowserAnnotationItem{ID: strings.Repeat("a", i+1), Number: i + 1, Text: "修改", Rect: BrowserAnnotationRect{Width: .1, Height: .1}, Target: &BrowserAnnotationTarget{Kind: "element", Tag: "div", Selector: strings.Repeat("s", 512), Path: strings.Repeat("p", 512), NearbyText: strings.Repeat("文", 240)}})
	}
	raw, _ = json.Marshal(a)
	if _, err := ParseBrowserAnnotation(raw); err == nil {
		t.Fatal("accepted excessive total target text")
	}
	a.Items = a.Items[:3]
	raw, _ = json.Marshal(a)
	if _, err := ParseBrowserAnnotation(raw); err != nil {
		t.Fatal(err)
	}
}
func TestBrowserAnnotationTargetsSurviveDraftAndHistoryRebuild(t *testing.T) {
	annotation, _ := targetAnnotationFixture(t)
	var file any
	raw, _ := json.Marshal(map[string]any{"name": "marked.png", "uri": "file:///marked.png", "browserAnnotation": annotation})
	_ = json.Unmarshal(raw, &file)
	draft, valid := validateDraft(RawDraft{Files: []any{file}})
	if !valid || !reflect.DeepEqual(draft.Files[0].BrowserAnnotation, annotation) {
		t.Fatal("draft lost target")
	}
	f := newHistoryFixture(t)
	attachment := QueuedAttachment{Name: "批注.png", Path: ".monkeyai/uploads/attachment-x/marked.png", IsImage: true, BrowserAnnotation: annotation}
	message := QueuedMessage{Text: "修改这些位置", Attachments: []QueuedAttachment{attachment}}
	prompt := message.Text + "\n" + annotation.Prompt() + "\n[图片] " + attachment.Path + "\t\"批注.png\""
	event, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "session/sendMessage", "params": map[string]any{"session_id": "session", "message": prompt}})
	if _, err := f.store.Record("session", EventInput{Direction: "out", Message: event, InputSnapshot: AnnotationInputSnapshot(message)}); err != nil {
		t.Fatal(err)
	}
	f.finish()
	verify := func(s *Store) {
		t.Helper()
		count := 0
		for _, stored := range f.page(s, PageOptions{}).Messages {
			if stored.Role != "user" {
				continue
			}
			count++
			if len(stored.Parts) != 2 || *stored.Parts[0].Text != message.Text || !reflect.DeepEqual(stored.Parts[1].BrowserAnnotation, annotation) {
				raw, _ := json.Marshal(stored)
				t.Fatalf("history lost target snapshot: %s", raw)
			}
		}
		if count != 1 {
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
		if bytes.Contains(event.Message, []byte("baseUri")) || bytes.Contains(event.Message, []byte("\"rect\"")) {
			t.Fatal("private UI metadata leaked into engine message")
		}
	}
}
