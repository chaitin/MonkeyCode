/**
 * [INPUT]: 依赖协议值规范化与 Go JSON 编码。
 * [OUTPUT]: 验证数组、嵌入字段、自定义编码及原始数据保持。
 * [POS]: JSON-RPC 出口格式的回归测试。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package jsonrpc

import (
	"encoding/json"
	"testing"
	"time"
)

type part struct {
	Type string `json:"type"`
}

type message struct {
	ID       string          `json:"id"`
	Parts    []part          `json:"parts"`
	Tags     []string        `json:"tags,omitempty"`
	Raw      json.RawMessage `json:"raw,omitempty"`
	At       time.Time       `json:"at"`
	hidden   []string
	Children []*message `json:"children"`
}

type marshaled struct{ Items []string }

func (c marshaled) MarshalJSON() ([]byte, error) { return []byte(`"custom"`), nil }

func encode(t *testing.T, value any) string {
	t.Helper()
	data, err := json.Marshal(fillNilSlices(value))
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func TestFillNilSlicesTurnsNilIntoEmptyArrays(t *testing.T) {
	var parts []part
	msg := &message{ID: "a", Parts: parts, Children: nil}
	original := msg
	out := encode(t, map[string]any{"message": msg, "list": []string(nil), "nested": []any{[]int(nil), map[string]any{"x": []part(nil)}}, "text": "ok", "none": nil})
	want := `{"list":[],"message":{"id":"a","parts":[],"at":"0001-01-01T00:00:00Z","children":[]},"nested":[[],{"x":[]}],"none":null,"text":"ok"}`
	if out != want {
		t.Fatalf("got %s\nwant %s", out, want)
	}
	// 调用方的值不被改写：共享的结构不能从发送路径上被并发改掉
	if original.Parts != nil || original.Children != nil {
		t.Fatal("the caller's message was mutated")
	}
}

func TestFillNilSlicesLeavesBytesAndCustomMarshalersAlone(t *testing.T) {
	out := encode(t, map[string]any{"raw": json.RawMessage(nil), "bytes": []byte(nil), "custom": marshaled{}, "ptr": &marshaled{}})
	want := `{"bytes":null,"custom":"custom","ptr":"custom","raw":null}`
	if out != want {
		t.Fatalf("got %s\nwant %s", out, want)
	}
	// omitempty 的空切片照样省略；没有 nil 切片的值原样返回，不拷贝
	msg := &message{ID: "b", Parts: []part{{Type: "text"}}, Tags: []string{}, Children: []*message{}}
	if fillNilSlices(msg) != any(msg) {
		t.Fatal("a value without nil slices must be returned as is")
	}
	if out := encode(t, msg); out != `{"id":"b","parts":[{"type":"text"}],"at":"0001-01-01T00:00:00Z","children":[]}` {
		t.Fatalf("got %s", out)
	}
}

// 非导出的嵌入结构体：encoding/json 会把它导出的字段提升上来，里面的 nil 切片同样要补
type base struct {
	Items []string `json:"items"`
	note  string
}

type derived struct {
	base
	*extra
	Name string `json:"name"`
}

type extra struct {
	Flags []int `json:"flags"`
}

func TestFillNilSlicesReachesPromotedFieldsOfUnexportedEmbeddedStructs(t *testing.T) {
	value := derived{Name: "x", extra: &extra{}}
	out := encode(t, value)
	if out != `{"items":[],"flags":[],"name":"x"}` {
		t.Fatalf("got %s", out)
	}
	if value.base.Items != nil || value.extra.Flags != nil {
		t.Fatal("the caller's value was mutated")
	}
	// 指针为 nil 的嵌入照常省略；没有 nil 切片时原样返回
	plain := derived{base: base{Items: []string{}}, Name: "y"}
	if fillNilSlices(plain).(derived).Name != "y" || encode(t, plain) != `{"items":[],"name":"y"}` {
		t.Fatalf("got %s", encode(t, plain))
	}
}
