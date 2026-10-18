//go:build darwin || linux

// [INPUT]: 依赖真实 PTY、xterm 内核与无人附着的会话。
// [OUTPUT]: 验证程序在首次客户端连接前即可取得光标查询应答并完成。
// [POS]: 从执行进程到协议应答的闭环，不以假 VT 或假进程代替。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package terminal

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/terminal/pty"
)

func TestRealProcessGetsReplyBeforeAnyAttachment(t *testing.T) {
	directory := t.TempDir()
	m, err := New(Options{Lookup: func(id string) (Session, error) { return Session{ID: id, Cwd: directory}, nil }, Config: func(s Session, size pty.Size) (pty.Config, error) {
		return pty.Config{Shell: "/bin/sh", Args: []string{"-c", `stty raw -echo; printf '\033[6n'; reply=$(dd bs=1 count=6 2>/dev/null); printf 'GOT:%s\n' "$reply"`}, Cwd: s.Cwd, Env: []string{"PATH=/usr/bin:/bin", "TERM=xterm-256color"}, Size: size}, nil
	}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
		defer cancel()
		if err := m.Shutdown(ctx); err != nil {
			t.Error(err)
		}
	})
	r := request(m, "session", 0)
	if _, err := m.Open(r); err != nil {
		t.Fatal(err)
	}
	awaitState(t, m, "session", "exited")
	var output strings.Builder
	var seq uint64
	for {
		events, _, _, err := m.Read(identity(m, r), seq, 16)
		if err != nil {
			t.Fatal(err)
		}
		if len(events) == 0 {
			break
		}
		for _, event := range events {
			output.Write(event.Data)
			seq = event.Seq
		}
	}
	if !strings.Contains(output.String(), "GOT:\x1b[1;1R") {
		t.Fatalf("missing internal terminal response: %q", output.String())
	}
}
