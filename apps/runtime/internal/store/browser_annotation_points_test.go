// [INPUT]: 真实批注校验、草稿与历史元数据。
// [OUTPUT]: 验证实际点击点无损往返且不进入模型正文，拒绝越界点。
// [POS]: 点击定位的持久化回归；不依赖网页或模型。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
)

func TestBrowserAnnotationPointRoundtrip(t *testing.T) {
	a := sampleBrowserAnnotation()
	a.Items[0].Point = &BrowserAnnotationPoint{X: .72, Y: .63}
	raw, err := json.Marshal(a)
	if err != nil {
		t.Fatal(err)
	}
	parsed, err := ParseBrowserAnnotation(raw)
	if err != nil || !reflect.DeepEqual(parsed, a) {
		t.Fatalf("click point lost: %+v %v", parsed, err)
	}
	var file any
	encoded, _ := json.Marshal(map[string]any{"name": "marked.png", "uri": "file:///marked.png", "browserAnnotation": a})
	_ = json.Unmarshal(encoded, &file)
	draft, valid := validateDraft(RawDraft{Files: []any{file}})
	if !valid || !reflect.DeepEqual(draft.Files[0].BrowserAnnotation, a) {
		t.Fatalf("draft point lost: %+v", draft)
	}
	for _, secret := range []string{"point", "0.72", "baseUri", "rect"} {
		if strings.Contains(parsed.Prompt(), secret) {
			t.Fatal("geometry leaked into model text")
		}
	}
}
func TestBrowserAnnotationPointBounds(t *testing.T) {
	for _, point := range []BrowserAnnotationPoint{{X: -.01, Y: .5}, {X: .5, Y: 1.01}} {
		a := sampleBrowserAnnotation()
		a.Items[0].Point = &point
		raw, _ := json.Marshal(a)
		if _, err := ParseBrowserAnnotation(raw); err == nil {
			t.Fatalf("accepted invalid point: %+v", point)
		}
	}
}
