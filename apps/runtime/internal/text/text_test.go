// [INPUT]: 依赖共享文本向量与 Go 文本实现。
// [OUTPUT]: 验证码点、空白和排序规则的跨语言一致性。
// [POS]: text 模块的契约回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package text

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"testing"
)

// The TS contract test runs these vectors against packages/protocol/text. Run
// the same frozen inputs against Go too, including emoji and JS-only whitespace.
func TestSharedTextVectors(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "packages", "contract", "vectors", "text.json"))
	if err != nil {
		t.Fatal(err)
	}
	type ordering struct{ Input, Sorted []string }
	var vectors struct {
		CodePointLength    [][2]json.RawMessage
		TruncateCodePoints [][3]json.RawMessage
		TailCodePoints     [][3]json.RawMessage
		CollapseWhitespace [][2]string
		CompareCodePoints  ordering
		CompareNames       ordering
	}
	if err := json.Unmarshal(data, &vectors); err != nil {
		t.Fatal(err)
	}
	t.Run("length", func(t *testing.T) {
		for _, row := range vectors.CodePointLength {
			input, want := decodeVector[string](t, row[0]), decodeVector[int](t, row[1])
			if got := CodePointLength(input); got != want {
				t.Errorf("length(%q)=%d, want %d", input, got, want)
			}
		}
	})
	for _, operation := range []struct {
		name string
		rows [][3]json.RawMessage
		run  func(string, int) string
	}{{"truncate", vectors.TruncateCodePoints, TruncateCodePoints}, {"tail", vectors.TailCodePoints, TailCodePoints}} {
		t.Run(operation.name, func(t *testing.T) {
			for _, row := range operation.rows {
				input, limit, want := decodeVector[string](t, row[0]), decodeVector[int](t, row[1]), decodeVector[string](t, row[2])
				if got := operation.run(input, limit); got != want {
					t.Errorf("%s(%q, %d)=%q, want %q", operation.name, input, limit, got, want)
				}
			}
		})
	}
	for _, operation := range []struct {
		name    string
		vector  ordering
		compare func(string, string) int
	}{{"code point ordering", vectors.CompareCodePoints, CompareCodePoints}, {"name ordering", vectors.CompareNames, CompareNames}} {
		t.Run(operation.name, func(t *testing.T) {
			got := slices.Clone(operation.vector.Input)
			slices.SortFunc(got, operation.compare)
			if !reflect.DeepEqual(got, operation.vector.Sorted) {
				t.Errorf("sorted=%q, want %q", got, operation.vector.Sorted)
			}
		})
	}
	t.Run("JS whitespace", func(t *testing.T) {
		for _, row := range vectors.CollapseWhitespace {
			if got := CollapseWhitespace(row[0]); got != row[1] {
				t.Errorf("collapse(%q)=%q, want %q", row[0], got, row[1])
			}
		}
	})
}

func decodeVector[T any](t *testing.T, raw json.RawMessage) T {
	t.Helper()
	var value T
	if err := json.Unmarshal(raw, &value); err != nil {
		t.Fatal(err)
	}
	return value
}
