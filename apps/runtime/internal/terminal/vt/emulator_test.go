// [INPUT]: 依赖内嵌 xterm、任意 UTF-8 分块和真实解析预算。
// [OUTPUT]: 验证跨块 Unicode、查询、资源预算、重排取消及与 Web 共用的尺寸样例。
// [POS]: 运行端 VT 行为门禁；不以候选库自带测试代替产品语义。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package vt

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/terminal/pty"
)

//go:embed testdata/resize.json
var resizeCases []byte

func TestResizeMatchesBrowserProfile(t *testing.T) {
	var cases []struct {
		Name  string
		Steps []struct {
			Output     string
			Repeat     int
			Cols, Rows int
		}
		Reply string
	}
	if err := json.Unmarshal(resizeCases, &cases); err != nil {
		t.Fatal(err)
	}
	for _, example := range cases {
		t.Run(example.Name, func(t *testing.T) {
			e := emulator(t)
			for _, step := range example.Steps {
				var err error
				if step.Output != "" {
					// 本例核对重排语义，按小帧填充历史；大帧耗时由独立基准量测。
					data := []byte(strings.Repeat(step.Output, max(step.Repeat, 1)))
					for len(data) > 0 && err == nil {
						n := min(len(data), 1024)
						_, err = e.Write(data[:n])
						data = data[n:]
					}
				} else {
					_, err = e.Resize(t.Context(), pty.Size{Cols: step.Cols, Rows: step.Rows})
				}
				if err != nil {
					t.Fatal(err)
				}
			}
			replies, err := e.Write([]byte("\x1b[6n"))
			if err != nil || len(replies) != 1 || string(replies[0]) != example.Reply {
				t.Fatalf("cursor reply %q, want %q: %v", replies, example.Reply, err)
			}
			if e.Memory() > MaxStateBytes {
				t.Fatalf("scrollback exceeded the state budget: %d", e.Memory())
			}
		})
	}
}

func emulator(t *testing.T) *Emulator {
	t.Helper()
	e, err := New(pty.Size{Cols: 80, Rows: 24})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(e.Close)
	return e
}

func TestQueriesDoNotNeedAnAttachedClient(t *testing.T) {
	e := emulator(t)
	replies, err := e.Write([]byte("abc\x1b[6n\x1b[c\x1b[18t\x1b]11;?\x07"))
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"\x1b[1;4R", "\x1b[?1;2c", "\x1b[8;24;80t", "\x1b]11;rgb:1515/1515/1515\x1b\\"}
	if len(replies) != len(want) {
		t.Fatalf("replies: %q", replies)
	}
	for i := range want {
		if string(replies[i]) != want[i] {
			t.Fatalf("reply %d: %q", i, replies[i])
		}
	}
}

func TestUTF8FragmentationPreservesCursorAndGraphemes(t *testing.T) {
	for _, chunk := range []int{1, 2, 3, 7, 16384} {
		t.Run(strconv.Itoa(chunk), func(t *testing.T) {
			e := emulator(t)
			data := []byte("你好e\u0301\U0001f468\u200d\U0001f469\u200d\U0001f467\u200d\U0001f466")
			for len(data) > 0 {
				n := min(chunk, len(data))
				if _, err := e.Write(data[:n]); err != nil {
					t.Fatal(err)
				}
				data = data[n:]
			}
			replies, err := e.Write([]byte("\x1b[6n"))
			if err != nil {
				t.Fatal(err)
			}
			if len(replies) != 1 || string(replies[0]) != "\x1b[1;8R" {
				t.Fatalf("chunk=%d replies=%q", chunk, replies)
			}
		})
	}
}

func TestAlternateScreenResizeAndSavedCursor(t *testing.T) {
	e := emulator(t)
	if _, err := e.Write([]byte("\x1b[3;4H\x1b[?1049hhello\x1b[?1049l")); err != nil {
		t.Fatal(err)
	}
	if _, err := e.Resize(t.Context(), pty.Size{Cols: 120, Rows: 40}); err != nil {
		t.Fatal(err)
	}
	replies, err := e.Write([]byte("\x1b[6n\x1b[18t"))
	if err != nil {
		t.Fatal(err)
	}
	if len(replies) != 2 || string(replies[0]) != "\x1b[3;4R" || string(replies[1]) != "\x1b[8;40;120t" {
		t.Fatalf("replies: %q", replies)
	}
}

func TestResizeCancellationInterruptsTheParser(t *testing.T) {
	e := emulator(t)
	// 保留真实 Resize 入口，让内核的 resize 故意不返回。
	if _, err := e.vm.RunString("__terminal.resize = function () { while (true) {} }"); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 25*time.Millisecond)
	defer cancel()
	started := time.Now()
	if _, err := e.Resize(ctx, pty.Size{Cols: 90, Rows: 30}); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("resize ignored its caller: %v", err)
	}
	if elapsed := time.Since(started); elapsed > time.Second {
		t.Fatalf("cancelled resize waited for the five-second budget: %v", elapsed)
	}
}

func TestLimitsHoldAcrossWritesAndC1Forms(t *testing.T) {
	for _, prefix := range []string{"\x1b]2;", "\u009d2;", "\x1bP", "\u0090"} {
		e := emulator(t)
		if _, err := e.Write([]byte(prefix)); err != nil {
			t.Fatal(err)
		}
		var err error
		for range 9 {
			_, err = e.Write(bytes.Repeat([]byte{'a'}, 1024))
			if err != nil {
				break
			}
		}
		if !errors.Is(err, ErrProtocol) {
			t.Fatalf("unbounded control string %q: %v", prefix, err)
		}
	}
	for _, value := range []string{"\x1b[999999999b", "\u009b999999999b", "\xc2\x1b[999999999b", "a" + strings.Repeat("\u0301", 17)} {
		e := emulator(t)
		if _, err := e.Write([]byte(value)); !errors.Is(err, ErrProtocol) {
			t.Fatalf("unbounded input %q: %v", value, err)
		}
	}
}

func TestPrivateQueriesCannotUseHostResources(t *testing.T) {
	e := emulator(t)
	replies, err := e.Write([]byte("\x1b]52;c;?\x07\x1b]8;;file:///private\x1b\\link\x1b]8;;\x1b\\\x1b[14t"))
	if err != nil || len(replies) != 0 {
		t.Fatalf("unexpected host query: %q %v", replies, err)
	}
	if e.Memory() <= 0 || e.Memory() > MaxStateBytes {
		t.Fatalf("state accounting: %d", e.Memory())
	}
	e.Close()
	if _, err := e.Write([]byte("x")); !errors.Is(err, ErrClosed) {
		t.Fatal(err)
	}
}
