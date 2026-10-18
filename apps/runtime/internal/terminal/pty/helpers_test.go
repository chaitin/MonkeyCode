// [INPUT]: 依赖真实 Process 的输出与测试生命周期。
// [OUTPUT]: 提供有界等待终端输出的跨平台测试辅助器。
// [POS]: 平台回归共用；取消测试后不会遗留阻塞的发送 goroutine。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package pty

import (
	"strings"
	"testing"
	"time"
)

type outputReader struct {
	t      *testing.T
	chunks chan string
	text   string
}

func readOutput(t *testing.T, p Process) *outputReader {
	t.Helper()
	r := &outputReader{t: t, chunks: make(chan string, 128)}
	done := make(chan struct{})
	t.Cleanup(func() { close(done) })
	go func() {
		defer close(r.chunks)
		data := make([]byte, 4096)
		for {
			n, err := p.Read(data)
			if n > 0 {
				select {
				case r.chunks <- string(data[:n]):
				case <-done:
					return
				}
			}
			if err != nil {
				return
			}
		}
	}()
	return r
}

func (r *outputReader) until(want string) string {
	r.t.Helper()
	timer := time.NewTimer(5 * time.Second)
	defer timer.Stop()
	for !strings.Contains(r.text, want) {
		select {
		case part, ok := <-r.chunks:
			r.text += part
			if !ok && !strings.Contains(r.text, want) {
				r.t.Fatalf("missing %q in %q", want, r.text)
			}
		case <-timer.C:
			r.t.Fatalf("timeout waiting for %q in %q", want, r.text)
		}
	}
	return r.text
}
