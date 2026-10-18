// [INPUT]: 依赖终端管理器、真实 WebSocket 与可选的 Chromium/Electron 显示探针。
// [OUTPUT]: 验证 1500 个小输出事件完整回放，不被客户端帧数预算断开。
// [POS]: 跨语言回放门禁；可控字节源只固定分块，流控与显示使用产品实现。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package remote_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"sync"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/terminal"
	"github.com/chaitin/MonkeyAI/runtime/internal/terminal/pty"
	"github.com/google/uuid"
)

type replayProcess struct {
	reader *io.PipeReader
	writer *io.PipeWriter
	done   chan struct{}
	once   sync.Once
}

func (p *replayProcess) Read(data []byte) (int, error)              { return p.reader.Read(data) }
func (p *replayProcess) Write(context.Context, []byte) (int, error) { return 0, io.ErrClosedPipe }
func (p *replayProcess) Resize(pty.Size) error                      { return nil }
func (p *replayProcess) Wait() (int, error)                         { <-p.done; return 0, nil }
func (p *replayProcess) Close(context.Context) error {
	p.once.Do(func() { _ = p.writer.Close(); _ = p.reader.Close(); close(p.done) })
	return nil
}

type replayBackend struct{ process *replayProcess }

func (replayBackend) Name() string                                             { return "replay-fixture" }
func (replayBackend) Available() error                                         { return nil }
func (b replayBackend) Start(context.Context, pty.Config) (pty.Process, error) { return b.process, nil }

func TestTerminalSmallFrameReplayBrowser(t *testing.T) {
	fixture := os.Getenv("MONKEYAI_TEST_TERMINAL_REPLAY")
	if fixture == "" {
		t.Skip("browser terminal replay fixture not requested")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 60*time.Second)
	defer cancel()
	r, w := io.Pipe()
	p := &replayProcess{reader: r, writer: w, done: make(chan struct{})}
	t.Cleanup(func() { _ = p.Close(context.Background()) })
	directory := t.TempDir()
	m, err := terminal.New(terminal.Options{Backend: replayBackend{p}, Lookup: func(id string) (terminal.Session, error) {
		return terminal.Session{ID: id, Cwd: directory}, nil
	}, Config: func(s terminal.Session, size pty.Size) (pty.Config, error) {
		return pty.Config{Shell: "replay-fixture", Cwd: s.Cwd, Size: size}, nil
	}})
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		deadline, cancel := context.WithTimeout(context.Background(), 4*time.Second)
		defer cancel()
		if err := m.Shutdown(deadline); err != nil {
			t.Error(err)
		}
	}()
	identity := terminal.Identity{RuntimeInstanceID: m.InstanceID(), SessionID: "terminal-replay", TerminalID: uuid.NewString()}
	if _, err := m.Open(terminal.OpenRequest{RuntimeInstanceID: identity.RuntimeInstanceID, SessionID: identity.SessionID, TerminalID: identity.TerminalID, Size: pty.Size{Cols: 80, Rows: 24}}); err != nil {
		t.Fatal(err)
	}
	const total = 1500
	seeded := make(chan error, 1)
	go func() {
		for range total {
			if _, err := w.Write([]byte("x")); err != nil {
				seeded <- err
				return
			}
		}
		seeded <- nil
	}()
	select {
	case err := <-seeded:
		if err != nil {
			t.Fatal(err)
		}
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	for {
		state, err := m.Get(identity.SessionID)
		if err != nil {
			t.Fatal(err)
		}
		if state.LastSeq == total {
			break
		}
		if ctx.Err() != nil {
			t.Fatal(ctx.Err())
		}
		time.Sleep(time.Millisecond)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		m.ServeHTTP(w, r, terminal.Peer{Subject: "review-fixture", Allowed: func() bool { return true }})
	}))
	defer server.Close()
	config, err := json.Marshal(map[string]any{"endpoint": map[string]any{"httpBase": server.URL, "token": "test"}, "identity": identity, "total": total})
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.CommandContext(ctx, "node", fixture)
	cmd.Stdin = bytes.NewReader(append(config, '\n'))
	var stdout, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	if err := cmd.Run(); err != nil {
		t.Fatalf("browser replay failed: %v\n%s\n%s", err, stdout.Bytes(), stderr.Bytes())
	}
	var result struct {
		OK     bool
		Frames int
	}
	if err := json.Unmarshal(stdout.Bytes(), &result); err != nil || !result.OK || result.Frames != total {
		t.Fatalf("incomplete browser replay: %s", stdout.Bytes())
	}
	t.Logf("replayed %d one-byte frames without reconnecting", result.Frames)
}
