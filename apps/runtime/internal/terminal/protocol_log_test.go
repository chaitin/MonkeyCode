// [INPUT]: 依赖终端管理器的协议失败日志与 VT 错误包装方式。
// [OUTPUT]: 验证判定日志区分解析超时、具体原因与应答队列溢出，且只取一行原因，不带终端内容或解析器调用栈。
// [POS]: 终端协议失败的诊断回归；不启动 PTY。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package terminal

import (
	"context"
	"errors"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/terminal/vt"
)

func TestProtocolFailureLogNamesStageAndSingleLineCause(t *testing.T) {
	var lines []string
	m := &Manager{options: Options{Log: func(line string) { lines = append(lines, line) }}}
	m.logProtocolFailure("vt write 16384 bytes after 612ms", errors.Join(vt.ErrProtocol, context.DeadlineExceeded))
	m.logProtocolFailure("vt write 10 bytes after 3ms", errors.Join(vt.ErrProtocol, errors.New("state over budget\n    at feed (bundle.js:1:2)")))
	m.logProtocolFailure("pty write", errors.New("write /dev/ptmx: input/output error"))
	m.logProtocolFailure("reply queue items=128 bytes=0 next=4", nil)
	want := []string{
		"[terminal] protocol failure: vt write 16384 bytes after 612ms: deadline exceeded",
		"[terminal] protocol failure: vt write 10 bytes after 3ms: state over budget",
		"[terminal] protocol failure: pty write: write /dev/ptmx: input/output error",
		"[terminal] protocol failure: reply queue items=128 bytes=0 next=4: unknown",
	}
	if len(lines) != len(want) {
		t.Fatalf("lines: %q", lines)
	}
	for i := range want {
		if lines[i] != want[i] {
			t.Fatalf("line %d: %q, want %q", i, lines[i], want[i])
		}
	}
	(&Manager{}).logProtocolFailure("vt resize", vt.ErrProtocol) // 未配置日志时不触发 panic
}
