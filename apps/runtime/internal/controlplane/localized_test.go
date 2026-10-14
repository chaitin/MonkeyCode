/**
 * [INPUT]: 依赖 Localized、SanitizeLocalized、SanitizeTags 与 ResourcePath。
 * [OUTPUT]: 验证多语言映射、标签与读取路径的清洗只丢异常条目。
 * [POS]: controlplane 展示字段清洗的单元测试。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package controlplane

import (
	"encoding/json"
	"fmt"
	"reflect"
	"strings"
	"testing"
)

func TestSanitizeLocalizedKeepsOnlyLanguageTagsWithText(t *testing.T) {
	got := SanitizeLocalized(map[string]any{"zh-CN": "代码评审", "en": "Code review", "": "x", "not a tag": "x", "fr": "  ", "de": 3, "ja": strings.Repeat("あ", maxLocalizedRunes+1)})
	want := Localized{"zh-CN": "代码评审", "en": "Code review"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v", got)
	}
	if SanitizeLocalized(map[string]any{"en": ""}) != nil || SanitizeLocalized("text") != nil || SanitizeLocalized(nil) != nil {
		t.Fatal("nothing usable must be nil so omitempty drops the field")
	}
	many := map[string]any{}
	for i := 0; i < maxLocalizedEntries+8; i++ {
		many["x-"+strings.Repeat("a", 1+i%7)+string(rune('a'+i%26))] = "t"
	}
	if len(SanitizeLocalized(many)) > maxLocalizedEntries {
		t.Fatal("entry count is not capped")
	}
	// 超出上限时按标签排序截断：每次刷新留下同一组语言，目录指纹不会无故变化
	wide := map[string]any{}
	for i := 0; i < maxLocalizedEntries+8; i++ {
		wide[fmt.Sprintf("xx-%02d", i)] = "t"
	}
	first := SanitizeLocalized(wide)
	for range 20 {
		if again := SanitizeLocalized(wide); !reflect.DeepEqual(again, first) {
			t.Fatal("truncation depends on map order")
		}
	}
	if _, kept := first["xx-00"]; !kept || len(first) != maxLocalizedEntries {
		t.Fatalf("kept %d entries: %v", len(first), first)
	}
}

func TestLocalizedDecodingNeverFailsTheRow(t *testing.T) {
	var row struct {
		Name     string    `json:"name"`
		NameI18n Localized `json:"name_i18n,omitempty"`
	}
	if err := json.Unmarshal([]byte(`{"name":"Review","name_i18n":["not","a","map"]}`), &row); err != nil || row.Name != "Review" || row.NameI18n != nil {
		t.Fatalf("err=%v row=%+v", err, row)
	}
	if err := json.Unmarshal([]byte(`{"name":"Review","name_i18n":{"zh-CN":"评审","en":7}}`), &row); err != nil || !reflect.DeepEqual(row.NameI18n, Localized{"zh-CN": "评审"}) {
		t.Fatalf("err=%v row=%+v", err, row)
	}
	encoded, _ := json.Marshal(struct {
		NameI18n Localized `json:"name_i18n,omitempty"`
	}{})
	if string(encoded) != "{}" {
		t.Fatalf("empty translations are sent: %s", encoded)
	}
}

func TestLocalizedFieldsAndTagsCleanRawRows(t *testing.T) {
	row := map[string]any{"name_i18n": map[string]any{"en": "Docs", "zh-CN": 1}, "description_i18n": "broken"}
	LocalizedFields(row)
	if !reflect.DeepEqual(row["name_i18n"], map[string]any{"en": "Docs"}) {
		t.Fatalf("name_i18n=%v", row["name_i18n"])
	}
	if _, present := row["description_i18n"]; present {
		t.Fatal("an unusable map should be removed, not sent as null")
	}
	tags, dropped := SanitizeTags([]any{map[string]any{"id": "a", "name": "Sales"}, map[string]any{"id": "a", "name": "Again"}, map[string]any{"id": "", "name": "x"}, map[string]any{"id": "b", "name": " "}, "c"})
	if !dropped || !reflect.DeepEqual(tags, []map[string]any{{"id": "a", "name": "Sales"}}) {
		t.Fatalf("tags=%v dropped=%v", tags, dropped)
	}
	if tags, dropped := SanitizeTags("oops"); len(tags) != 0 || !dropped {
		t.Fatal("a non-list is reported and becomes empty")
	}
	if tags, dropped := SanitizeTags(nil); len(tags) != 0 || dropped {
		t.Fatal("a missing list is not a problem")
	}
}

func TestResourcePathOnlyAcceptsServerRelativePaths(t *testing.T) {
	for value, ok := range map[any]bool{"/api/v1/experts/a/avatar?v=1": true, "//evil.example/x": false, "https://evil.example/x": false, "": false, 7: false} {
		if _, got := ResourcePath(value); got != ok {
			t.Fatalf("%v → %v", value, got)
		}
	}
}
