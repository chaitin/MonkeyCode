// [INPUT]: 依赖真实中转、runtime App、ACP、PTY 和可选 Web 客户端/界面探针。
// [OUTPUT]: 验证 shell 执行与输出经伪终端返回、保活、接管、两版 Electron 工作台移动和目标上可用的 Vim/top。
// [POS]: 终端跨通道集成回归；单机夹具不替代 Mac/Win 双机或 Win7 验收。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package remote_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/chaitin/MonkeyAI/runtime/internal/terminal"
	"github.com/chaitin/MonkeyAI/runtime/internal/terminal/pty"
	"github.com/coder/websocket"
	"github.com/google/uuid"
)

func TestWebTerminalClientThroughRealRelay(t *testing.T) {
	terminalClientProbe(t, "MONKEYAI_TEST_TERMINAL_CLIENT", 30*time.Second)
}

func TestTerminalBrowserThroughRealRelay(t *testing.T) {
	terminalClientProbe(t, "MONKEYAI_TEST_TERMINAL_BROWSER", 90*time.Second)
}

func terminalClientProbe(t *testing.T, variable string, timeout time.Duration) {
	t.Helper()
	fixture := os.Getenv(variable)
	if fixture == "" {
		t.Skip("Node terminal interop fixture not requested")
	}
	if runtime.GOOS != "windows" {
		t.Setenv("SHELL", "/bin/sh")
	} else {
		t.Setenv("COMSPEC", filepath.Join(os.Getenv("SystemRoot"), "System32", "cmd.exe"))
	}
	workspace := ""
	f := endpointSetupFeatures(t, "http", true, 5000, nil, map[string]bool{"terminal_ws": true}, func(disk *store.Store, id string) {
		info, _ := disk.Get(id)
		workspace = info.Cwd
		if err := os.MkdirAll(workspace, 0700); err != nil {
			t.Fatal(err)
		}
	})
	ticket := f.ticket(map[string]any{})
	marker := "terminal-" + uuid.NewString()
	_, vimError := exec.LookPath("vim")
	vim := runtime.GOOS != "windows" && vimError == nil
	_, topError := exec.LookPath("top")
	top := runtime.GOOS != "windows" && topError == nil
	data, err := json.Marshal(map[string]any{"endpoint": map[string]any{"httpBase": ticket.Base, "token": ticket.Token, "target": map[string]string{"serverId": f.id.ServerID, "userId": f.id.UserID, "machineId": f.id.MachineID, "transport": "relay", "name": "execution-device"}}, "sessionId": f.sessionID, "platform": runtime.GOOS, "marker": marker, "vim": vim, "top": top})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, "node", fixture)
	cmd.Stdin = bytes.NewReader(append(data, '\n'))
	var stdout, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	err = cmd.Run()
	output := stdout.Bytes()
	if err != nil {
		t.Fatalf("Web terminal interop failed: %v\n%s\n%s", err, output, stderr.Bytes())
	}
	var result struct{ OK bool }
	if err := json.Unmarshal(output, &result); err != nil || !result.OK {
		t.Fatalf("invalid interop result: %s", output)
	}
	contents, err := os.ReadFile(filepath.Join(workspace, "terminal-client.txt"))
	if err != nil || strings.TrimSpace(string(contents)) != marker {
		t.Fatalf("command did not write in execution workspace: %q %v", contents, err)
	}
	if _, err := os.Stat(filepath.Join(workspace, "terminal-old-controller.txt")); !os.IsNotExist(err) {
		t.Fatalf("old observer submitted input: %v", err)
	}
	if variable == "MONKEYAI_TEST_TERMINAL_BROWSER" && vim {
		contents, err := os.ReadFile(filepath.Join(workspace, "terminal-vim.txt"))
		if err != nil || strings.TrimSpace(string(contents)) != "终端编辑🙂" {
			t.Fatalf("full-screen editor did not save Unicode on the execution device: %q %v", contents, err)
		}
	}
}

func terminalState(t *testing.T, ws *websocket.Conn, id string) terminal.State {
	t.Helper()
	result := rpc(t, ws, "_monkeyai/terminal/get", map[string]any{"sessionId": id})
	if result["error"] != nil {
		t.Fatal(string(result["error"]))
	}
	var state terminal.State
	if err := json.Unmarshal(result["result"], &state); err != nil {
		t.Fatal(err)
	}
	return state
}

func TestTerminalThroughRealRelayExecutesOnTargetAndSurvivesDetach(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Setenv("SHELL", "/bin/sh")
	} else {
		t.Setenv("COMSPEC", filepath.Join(os.Getenv("SystemRoot"), "System32", "cmd.exe"))
	}
	f := endpointSetupFeatures(t, "https", true, 5000, nil, map[string]bool{"terminal_ws": true}, func(disk *store.Store, id string) {
		info, _ := disk.Get(id)
		if err := os.MkdirAll(info.Cwd, 0700); err != nil {
			t.Fatal(err)
		}
	})
	ticket := f.ticket(map[string]any{})
	acp := f.connect(ticket)
	initialized := rpc(t, acp, "initialize", map[string]any{"protocolVersion": 1})
	if !bytes.Contains(initialized["result"], []byte(`"terminal"`)) {
		t.Fatalf("missing terminal capability: %s", initialized["result"])
	}
	state := terminalState(t, acp, f.sessionID)
	id := uuid.NewString()
	opened := rpc(t, acp, "_monkeyai/terminal/open", terminal.OpenRequest{SessionID: f.sessionID, RuntimeInstanceID: state.RuntimeInstanceID, TerminalID: id, ExpectedRevision: state.SlotRevision, Size: pty.Size{Cols: 80, Rows: 24}})
	if opened["error"] != nil {
		t.Fatal(string(opened["error"]))
	}
	until := time.Now().Add(5 * time.Second)
	for state.State != "running" && time.Now().Before(until) {
		time.Sleep(10 * time.Millisecond)
		state = terminalState(t, acp, f.sessionID)
	}
	if state.State != "running" {
		t.Fatalf("terminal did not start: %+v", state)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	socket, _, err := websocket.Dial(ctx, strings.Replace(ticket.Base, "http", "ws", 1)+"terminal", &websocket.DialOptions{HTTPClient: f.http.Client(), Subprotocols: []string{terminal.Subprotocol, "monkeyai.token." + ticket.Token}})
	if err != nil {
		t.Fatal(err)
	}
	defer socket.CloseNow()
	send := func(value any) {
		data, _ := json.Marshal(value)
		if err := socket.Write(ctx, websocket.MessageText, data); err != nil {
			t.Fatal(err)
		}
	}
	send(terminal.AttachRequest{Type: "attach", Identity: terminal.Identity{SessionID: f.sessionID, RuntimeInstanceID: state.RuntimeInstanceID, TerminalID: id}, ViewID: uuid.NewString(), ViewGeneration: 1, Mode: "control-if-free"})
	var generation uint64
	var last uint64
	for {
		_, data, err := socket.Read(ctx)
		if err != nil {
			t.Fatal(err)
		}
		var frame struct {
			Type       string `json:"type"`
			Seq        uint64 `json:"seq"`
			Generation uint64 `json:"controlGeneration"`
			Nonce      string `json:"nonce"`
			Code       string `json:"code"`
		}
		if err := json.Unmarshal(data, &frame); err != nil {
			t.Fatal(err)
		}
		if frame.Type == "error" {
			t.Fatalf("attach: %s", data)
		}
		if frame.Type == "attached" || frame.Type == "control" {
			generation = frame.Generation
		}
		if frame.Type == "output" || frame.Type == "size" {
			last = frame.Seq
			send(map[string]any{"type": "ack", "seq": last})
		}
		if frame.Type == "heartbeat" {
			send(map[string]any{"type": "heartbeat", "nonce": frame.Nonce})
		}
		if frame.Type == "replay_end" {
			send(map[string]any{"type": "ack", "seq": last})
			break
		}
	}
	// 标记经变量拼出，键入回显里不含 MARK_OUTPUT；只有 shell 自己的输出经伪终端返回时才能看到它。
	command := "MKPROBE=MARK_; printf 'FROM_REMOTE_TERMINAL' > terminal-probe.txt; echo ${MKPROBE}OUTPUT\n"
	if runtime.GOOS == "windows" {
		command = "set MKPROBE=MARK_& echo FROM_REMOTE_TERMINAL> terminal-probe.txt& call echo %MKPROBE%OUTPUT\r"
	}
	send(map[string]any{"type": "input", "inputSeq": 1, "controlGeneration": generation, "data": base64.StdEncoding.EncodeToString([]byte(command))})
	var output []byte
	acknowledged := false
	for !acknowledged || !bytes.Contains(output, []byte("MARK_OUTPUT")) {
		_, data, err := socket.Read(ctx)
		if err != nil {
			t.Fatalf("shell output did not arrive through the terminal: %v\n%q", err, output)
		}
		var frame struct {
			Type  string `json:"type"`
			Seq   uint64 `json:"seq"`
			Code  string `json:"code"`
			Data  string `json:"data"`
			Nonce string `json:"nonce"`
		}
		if err := json.Unmarshal(data, &frame); err != nil {
			t.Fatal(err)
		}
		if frame.Type == "error" {
			t.Fatalf("terminal input rejected: %s", frame.Code)
		}
		if frame.Type == "output" || frame.Type == "size" {
			send(map[string]any{"type": "ack", "seq": frame.Seq})
		}
		if frame.Type == "output" {
			raw, err := base64.StdEncoding.DecodeString(frame.Data)
			if err != nil {
				t.Fatal(err)
			}
			output = append(output, raw...)
		}
		if frame.Type == "heartbeat" {
			send(map[string]any{"type": "heartbeat", "nonce": frame.Nonce})
		}
		if frame.Type == "input_ack" {
			acknowledged = true
		}
	}
	path := filepath.Join(f.profile, "workspace", "terminal-probe.txt")
	until = time.Now().Add(3 * time.Second)
	for time.Now().Before(until) {
		data, _ := os.ReadFile(path)
		if strings.TrimSpace(string(data)) == "FROM_REMOTE_TERMINAL" {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	data, err := os.ReadFile(path)
	if err != nil || strings.TrimSpace(string(data)) != "FROM_REMOTE_TERMINAL" {
		t.Fatalf("command did not execute in target workspace: %q %v", data, err)
	}
	_ = socket.CloseNow()
	if current := terminalState(t, acp, f.sessionID); current.TerminalID != id || current.State != "running" {
		t.Fatalf("detach ended process: %+v", current)
	}
	closed := rpc(t, acp, "_monkeyai/terminal/close", terminal.Identity{SessionID: f.sessionID, RuntimeInstanceID: state.RuntimeInstanceID, TerminalID: id})
	if closed["error"] != nil {
		t.Fatal(string(closed["error"]))
	}
	until = time.Now().Add(4 * time.Second)
	for time.Now().Before(until) {
		if terminalState(t, acp, f.sessionID).State == "closed" {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("terminal did not finish closing")
}

func TestTerminalCapabilityRequiresRelayFeatureAndControlScope(t *testing.T) {
	for _, feature := range []bool{false, true} {
		f := endpointSetupFeatures(t, "https", false, 5000, nil, map[string]bool{"terminal_ws": feature})
		for _, scopes := range [][]string{{access.SessionRead}, {access.SessionRead, access.SessionControl}} {
			ticket := f.ticket(map[string]any{"scopes": scopes})
			ws := f.connect(ticket)
			response := rpc(t, ws, "initialize", map[string]any{"protocolVersion": 1})
			present := bytes.Contains(response["result"], []byte(`"terminal"`))
			if present != (feature && len(scopes) == 2) {
				t.Fatalf("unexpected capability: %s", response["result"])
			}
			if !present {
				if got := rpc(t, ws, "_monkeyai/terminal/list", map[string]any{}); got["error"] == nil {
					t.Fatal("unnegotiated terminal API accepted")
				}
			}
		}
	}
}
