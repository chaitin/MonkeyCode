// [INPUT]: 依赖发布服务、真实 TLS/yamux、中转签名、runtime App 与原生 PTY。
// [OUTPUT]: 验证定时和主动发现后的能力增减、旧 ACP 断开、原终端保活及身份不变。
// [POS]: 服务端升级后的业务回归；重连使用现有授权，不经过登录或开关切换。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package remote_test

import (
	"bytes"
	"context"
	"errors"
	"maps"
	"os"
	"path/filepath"
	"runtime"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/remote"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/chaitin/MonkeyAI/runtime/internal/terminal"
	"github.com/chaitin/MonkeyAI/runtime/internal/terminal/pty"
	"github.com/coder/websocket"
	"github.com/google/uuid"
)

func TestServiceRenegotiatesTerminalCapabilityAndPreservesProcess(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Setenv("COMSPEC", filepath.Join(os.Getenv("SystemRoot"), "System32", "cmd.exe"))
	} else {
		t.Setenv("SHELL", "/bin/sh")
	}
	for _, automatic := range []bool{false, true} {
		name := "manual-refresh"
		if automatic {
			name = "periodic-discovery"
		}
		t.Run(name, func(t *testing.T) {
			var enabled atomic.Bool
			var failures atomic.Int32
			online := make(chan remote.ServiceStatus, 8)
			features := map[string]bool{"runtime_relay": true, "desktop_managed": true, "device_binding": true}
			f := endpointSetupTuned(t, "https", true, 5000, nil, features, endpointTuning{
				service: func(options remote.ServiceOptions) remote.ServiceOptions {
					discover := options.Discover
					options.Discover = func(ctx context.Context) (*controlplane.RuntimeMetadata, error) {
						metadata, err := discover(ctx)
						if err != nil {
							return nil, err
						}
						fresh := *metadata
						fresh.Features = maps.Clone(metadata.Features)
						fresh.Features["terminal_ws"] = enabled.Load()
						return &fresh, nil
					}
					options.DiscoveryInterval = time.Hour
					if automatic {
						options.DiscoveryInterval = 20 * time.Millisecond
					}
					options.Changed = func(status remote.ServiceStatus) {
						if status.Phase == "error" {
							failures.Add(1)
						}
						if status.Phase == "online" {
							select {
							case online <- status:
							case <-t.Context().Done():
							}
						}
					}
					return options
				},
			}, func(disk *store.Store, id string) {
				info, _ := disk.Get(id)
				if err := os.MkdirAll(info.Cwd, 0700); err != nil {
					t.Fatal(err)
				}
			})
			waitOnline := func() remote.ServiceStatus {
				t.Helper()
				select {
				case status := <-online:
					return status
				case <-time.After(5 * time.Second):
					t.Fatal("service did not become online", f.service.Status())
					return remote.ServiceStatus{}
				}
			}
			initial := waitOnline()
			connect := func(ticket connectionTicket, wantTerminal bool) *websocket.Conn {
				t.Helper()
				ws := f.connect(ticket)
				response := rpc(t, ws, "initialize", map[string]any{"protocolVersion": 1})
				if response["error"] != nil || bytes.Contains(response["result"], []byte(`"terminal"`)) != wantTerminal {
					t.Fatalf("terminal capability = %s, error = %s, want %t", response["result"], response["error"], wantTerminal)
				}
				if !wantTerminal {
					if got := rpc(t, ws, "_monkeyai/terminal/list", map[string]any{}); got["error"] == nil {
						t.Fatal("terminal API accepted without negotiated capability")
					}
				}
				return ws
			}
			scopes := []string{access.SessionRead, access.SessionControl}
			ticket := f.ticket(map[string]any{"scopes": scopes})
			ws := connect(ticket, false)
			change := func(value bool) {
				t.Helper()
				enabled.Store(value)
				if !automatic {
					f.service.Refresh()
				}
				current := waitOnline()
				if current.Device == nil || initial.Device == nil || current.Device.Identity != initial.Device.Identity || current.Device.PublicKey != initial.Device.PublicKey || current.Device.Generation != initial.Device.Generation || !current.Device.Enabled {
					t.Fatal("capability refresh changed identity or the user switch", current)
				}
				ctx, cancel := context.WithTimeout(t.Context(), time.Second)
				defer cancel()
				for {
					if _, _, err := ws.Read(ctx); err != nil {
						if errors.Is(ctx.Err(), context.DeadlineExceeded) {
							t.Fatal("old ACP connection survived capability change")
						}
						break
					}
				}
				refreshed := f.ticket(map[string]any{"connection_id": ticket.ID})
				if refreshed.ID != ticket.ID {
					t.Fatal("capability refresh created another logical client connection")
				}
				ticket = refreshed
				ws = connect(ticket, value)
			}
			change(true)
			state := terminalState(t, ws, f.sessionID)
			id := uuid.NewString()
			opened := rpc(t, ws, "_monkeyai/terminal/open", terminal.OpenRequest{SessionID: f.sessionID, RuntimeInstanceID: state.RuntimeInstanceID, TerminalID: id, ExpectedRevision: state.SlotRevision, Size: pty.Size{Cols: 80, Rows: 24}})
			if opened["error"] != nil {
				t.Fatal(string(opened["error"]))
			}
			until := time.Now().Add(5 * time.Second)
			for state.State != "running" && time.Now().Before(until) {
				time.Sleep(10 * time.Millisecond)
				state = terminalState(t, ws, f.sessionID)
			}
			if state.State != "running" {
				t.Fatal("terminal did not start", state)
			}
			change(false)
			change(true)
			current := terminalState(t, ws, f.sessionID)
			if current.RuntimeInstanceID != state.RuntimeInstanceID || current.TerminalID != id || current.State != "running" {
				t.Fatal("capability renegotiation replaced or terminated the shell", current)
			}
			readOnly := connect(f.ticket(map[string]any{"scopes": []string{access.SessionRead}}), false)
			_ = readOnly.CloseNow()
			if failures.Load() != 0 {
				t.Fatal("normal capability change was reported as an access error")
			}
		})
	}
}
