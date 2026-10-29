// [INPUT]: 依赖 JSONL 倒读、临时文件与可计数的 ReaderAt。
// [OUTPUT]: 验证原始日志尾行恢复、历史游标严格校验及有界尾部读取。
// [POS]: store 文件边界回归；不把崩溃留下的半条记录当成已提交事件。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"io"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestRawLogReverseSkipsOnlyIncompleteTail(t *testing.T) {
	for _, tc := range []struct {
		name string
		data string
		want []string
	}{
		{name: "empty"},
		{name: "complete", data: "first\nlast\n", want: []string{"last", "first"}},
		{name: "partial", data: "first\nlast\npartial", want: []string{"last", "first"}},
		{name: "large partial", data: "first\n" + strings.Repeat("x", 10_000), want: []string{"first"}},
		{name: "partial utf8", data: "first\n\xe4\xb8", want: []string{"first"}},
		{name: "no complete records", data: "partial"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "events.jsonl")
			if err := os.WriteFile(path, []byte(tc.data), 0o600); err != nil {
				t.Fatal(err)
			}
			var got []string
			err := readLinesReverse(path, int64(len(tc.data)), reverseOptions{skipPartialTail: true}, func(line Line) error {
				got = append(got, string(line.Raw))
				if tc.data[line.Start:line.End] != string(line.Raw)+"\n" {
					t.Fatal("record offsets moved while skipping the tail")
				}
				return nil
			})
			if err != nil || !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("records=%q, want=%q, err=%v", got, tc.want, err)
			}
			if tc.data != "" && !strings.HasSuffix(tc.data, "\n") {
				if err := readLinesReverse(path, int64(len(tc.data)), reverseOptions{}, func(Line) error { return nil }); err == nil {
					t.Fatal("history cursor silently skipped an incomplete record")
				}
			}
			if err := readLinesReverse(path, int64(len(tc.data))+1, reverseOptions{skipPartialTail: true}, func(Line) error { return nil }); err == nil {
				t.Fatal("out-of-range offset accepted")
			}
		})
	}
}

func TestRawLogReverseRejectsCorruptCompleteTail(t *testing.T) {
	path := filepath.Join(t.TempDir(), "events.jsonl")
	data := []byte("first\n\xff\npartial")
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
	err := readLinesReverse(path, int64(len(data)), reverseOptions{skipPartialTail: true}, func(Line) error {
		t.Fatal("complete corrupt record was skipped")
		return nil
	})
	if err == nil {
		t.Fatal("invalid UTF-8 in a complete record accepted")
	}
}

type measuredReaderAt struct {
	io.ReaderAt
	readBytes int
}

func (r *measuredReaderAt) ReadAt(p []byte, offset int64) (int, error) {
	n, err := r.ReaderAt.ReadAt(p, offset)
	r.readBytes += n
	return n, err
}

func TestCompleteTailLookupDoesNotReadHistoryPrefix(t *testing.T) {
	prefix := strings.Repeat("old record\n", 100_000)
	for _, tail := range []string{"", "partial", strings.Repeat("x", 10_000)} {
		data := prefix + tail
		reader := &measuredReaderAt{ReaderAt: strings.NewReader(data)}
		end, err := lastRecordEnd(reader, int64(len(data)))
		if err != nil || end != int64(len(prefix)) {
			t.Fatalf("end=%d, want=%d, err=%v", end, len(prefix), err)
		}
		if reader.readBytes > len(tail)+reverseChunkBytes {
			t.Fatalf("tail lookup read %d bytes for a %d-byte tail", reader.readBytes, len(tail))
		}
	}
	if _, err := lastRecordEnd(strings.NewReader("short"), 10); err == nil {
		t.Fatal("short read was hidden")
	}
}
