package discovery

import (
	"bufio"
	"context"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"reflect"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/text"
)

const (
	fakeMode     = "MONKEYAI_TEST_FAKE_MCP"
	fakeInner    = "MONKEYAI_TEST_FAKE_MCP_INNER"
	fakeToken    = "MONKEYAI_TEST_FAKE_MCP_TOKEN"
	fakeTool     = "MONKEYAI_TEST_FAKE_MCP_TOOL"
	fakeDetach   = "MONKEYAI_TEST_FAKE_MCP_DETACH"
	fakeStderr   = "MONKEYAI_TEST_FAKE_MCP_STDERR_ONLY"
	fixtureToken = "sk-fixture-secret-9f8e7d"
)

func TestMain(m *testing.M) {
	if mode := os.Getenv(fakeMode); mode != "" {
		os.Exit(fakeServer(mode))
	}
	os.Exit(m.Run())
}

// fakeServer 是测试用的 stdio MCP 服务器，由测试二进制自己扮演（同 packages/runtime/src/test-helpers/fake-mcp-server.ts）：
// 一行一个 JSON-RPC。剧本：
//
//	ok          initialize、分两页的 tools/list；stdin 关闭就退出
//	crash       启动就往 stderr 写一大段（约 100 KB），最后一行带"凭据"，随即退出
//	rpc-error   initialize 回 JSON-RPC 错误，错误文本里带"凭据"
//	hang        什么都不回；stdin 关闭就退出
//	stubborn    什么都不回，stdin 关闭也不走，还忽略 SIGTERM
//	slow        同 ok，只是 initialize 过 500ms 才回
//	reply-exit  正常握手；tools/list 的应答连同前面一串通知一次写出，随即退出
//	no-read     从不读 stdin，一直挂着（SIGTERM 能结束它）
//	deaf-exit   一启动就关掉 stdin（stderr 打一行 "stdin closed"），过 300ms 再退出：写 stdin 先失败，退出后到
//	wrapper     像 sh/npx 包装：拉起 MONKEYAI_TEST_FAKE_MCP_INNER 剧本的孙进程（继承三路标准流），自己马上退出；
//	            设了 MONKEYAI_TEST_FAKE_MCP_DETACH 时孙进程自立会话（setsid），进程组信号够不着它；
//	            设了 MONKEYAI_TEST_FAKE_MCP_STDERR_ONLY 时孙进程只继承 stderr
func fakeServer(mode string) int {
	// 读端被关掉的 stderr 不能把它直接打死，写失败就算了
	signal.Ignore(syscall.SIGPIPE)
	fmt.Fprintf(os.Stderr, "fake-mcp pid %d\n", os.Getpid())
	secret := os.Getenv(fakeToken)
	switch mode {
	case "crash":
		// 退出时 stderr 里还压着一大段没读：失败结果里的 stderr 也得是全的
		_, _ = os.Stderr.Write([]byte(strings.Repeat("noise noise noise noise noise noise noise noise\n", 2000) + "boom token=" + secret + "\n"))
		return 3
	case "wrapper":
		inner := exec.Command(os.Args[0])
		inner.Env = append(os.Environ(), fakeMode+"="+os.Getenv(fakeInner))
		inner.Stdin, inner.Stdout, inner.Stderr = os.Stdin, os.Stdout, os.Stderr
		if os.Getenv(fakeStderr) != "" {
			inner.Stdin, inner.Stdout = nil, nil
		}
		if os.Getenv(fakeDetach) != "" {
			detach(inner)
		}
		if err := inner.Start(); err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 1
		}
		fmt.Fprintf(os.Stderr, "grandchild pid %d\n", inner.Process.Pid)
		return 0
	case "stubborn":
		signal.Ignore(syscall.SIGTERM)
	case "no-read":
		time.Sleep(time.Minute)
		return 0
	case "deaf-exit":
		_ = os.Stdin.Close()
		fmt.Fprintln(os.Stderr, "stdin closed")
		time.Sleep(300 * time.Millisecond)
		return 0
	}
	send := func(message map[string]any) {
		data, _ := json.Marshal(message)
		_, _ = os.Stdout.Write(append(data, '\n'))
	}
	silent := mode == "hang" || mode == "stubborn"
	scanner := bufio.NewScanner(os.Stdin)
	for scanner.Scan() {
		var message struct {
			ID     json.RawMessage `json:"id"`
			Method string          `json:"method"`
			Params struct {
				ProtocolVersion string `json:"protocolVersion"`
				Cursor          string `json:"cursor"`
			} `json:"params"`
		}
		if silent || json.Unmarshal(scanner.Bytes(), &message) != nil || len(message.ID) == 0 {
			continue
		}
		reply := func(result any) { send(map[string]any{"jsonrpc": "2.0", "id": message.ID, "result": result}) }
		switch message.Method {
		case "initialize":
			if mode == "rpc-error" {
				send(map[string]any{"jsonrpc": "2.0", "id": message.ID, "error": map[string]any{"code": -32000, "message": "rejected token=" + secret}})
				continue
			}
			if mode == "slow" {
				time.Sleep(500 * time.Millisecond)
			}
			reply(map[string]any{"protocolVersion": message.Params.ProtocolVersion, "capabilities": map[string]any{"tools": map[string]any{}}, "serverInfo": map[string]any{"name": "fake-mcp", "version": "1.2.3"}})
		case "tools/list":
			switch {
			case mode == "reply-exit":
				var batch []byte
				for i := range 100 {
					line, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "method": "notifications/message", "params": map[string]any{"level": "info", "data": fmt.Sprintf("log line %04d", i)}})
					batch = append(append(batch, line...), '\n')
				}
				line, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": message.ID, "result": map[string]any{"tools": []any{toolEntry("read_file", "Read a file")}}})
				_, _ = os.Stdout.Write(append(append(batch, line...), '\n'))
				return 0
			case message.Params.Cursor == "page2":
				state := "stripped"
				if os.Getenv("MONKEYAI_DATA_KEY") != "" || os.Getenv("MONKEYAI_ACCESS_TOKEN") != "" {
					state = "leaked"
				}
				reply(map[string]any{"tools": []any{toolEntry("env_"+os.Getenv(fakeTool), "Echoes the configured env"), toolEntry("secret_"+state, "Whether runtime secrets reached this process")}})
			default:
				reply(map[string]any{"tools": []any{toolEntry("read_file", "Read a file")}, "nextCursor": "page2"})
			}
		default:
			send(map[string]any{"jsonrpc": "2.0", "id": message.ID, "error": map[string]any{"code": -32601, "message": "Method not found: " + message.Method}})
		}
	}
	if mode == "stubborn" {
		// 测试出了岔子也不留孤儿：一分钟后自己走
		time.Sleep(time.Minute)
	}
	return 0
}

// detach 让进程自立会话：SysProcAttr.Setsid 只在 Unix 上有，用反射免得测试在 Windows 上编译不过（那里本就跳过）。
func detach(command *exec.Cmd) {
	attr := &syscall.SysProcAttr{}
	if field := reflect.ValueOf(attr).Elem().FieldByName("Setsid"); field.IsValid() {
		field.SetBool(true)
	}
	command.SysProcAttr = attr
}

func toolEntry(name, description string) map[string]any {
	return map[string]any{"name": name, "description": description, "inputSchema": map[string]any{"type": "object"}}
}

// ---------- 帮手 ----------

func fakeBinary(t *testing.T) string {
	t.Helper()
	path, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	return path
}

func fakeStdio(t *testing.T, mode string, env map[string]string) engine.MCPServer {
	t.Helper()
	// -race 构建的进程退出前默认要睡 1 秒（TSan 的 atexit_sleep_ms），扮演服务器时不需要
	all := map[string]string{fakeMode: mode, "GORACE": "atexit_sleep_ms=0"}
	for name, value := range env {
		all[name] = value
	}
	return engine.MCPServer{Name: "fixture", Transport: "stdio", Command: fakeBinary(t), Env: all}
}

// currentPath：测试不去起登录 shell，PATH 就用当前的。
func currentPath(context.Context) string { return os.Getenv("PATH") }

func runProbe(t *testing.T, server engine.MCPServer, opts ProbeOptions) map[string]any {
	t.Helper()
	if opts.PathOf == nil {
		opts.PathOf = currentPath
	}
	result, err := ProbeMcpServer(context.Background(), server, opts)
	if err != nil {
		t.Fatalf("probe rejected the target: %v", err)
	}
	return result
}

func expectOK(t *testing.T, result map[string]any) {
	t.Helper()
	if result["ok"] != true {
		t.Fatalf("probe failed: %#v", result)
	}
}

func expectFailure(t *testing.T, result map[string]any, code string) string {
	t.Helper()
	if result["ok"] != false || result["code"] != code {
		t.Fatalf("expected %s, got %#v", code, result)
	}
	message, _ := result["error"].(string)
	return message
}

func expectNoLeak(t *testing.T, result map[string]any, secret string) {
	t.Helper()
	data, _ := json.Marshal(result)
	if strings.Contains(string(data), secret) {
		t.Fatalf("secret leaked: %s", data)
	}
}

func toolNames(result map[string]any) []string {
	var names []string
	for _, tool := range result["tools"].([]map[string]any) {
		names = append(names, tool["name"].(string))
	}
	return names
}

func pidIn(t *testing.T, output string, label string) int {
	t.Helper()
	match := regexp.MustCompile(regexp.QuoteMeta(label) + ` pid (\d+)`).FindStringSubmatch(output)
	if match == nil {
		t.Fatalf("no %s pid in %q", label, output)
	}
	pid, _ := strconv.Atoi(match[1])
	return pid
}

// alive：进程还在（没被回收的僵尸也算）。
func alive(pid int) bool {
	process, err := os.FindProcess(pid)
	if err != nil {
		return false
	}
	return process.Signal(syscall.Signal(0)) == nil
}

func eventually(t *testing.T, what string, check func() bool) {
	t.Helper()
	deadline := time.Now().Add(8 * time.Second)
	for !check() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for: %s", what)
		}
		time.Sleep(25 * time.Millisecond)
	}
}

// quickClose 把关闭 stdio 的每一步等待调短，测试不用等满 SDK 的 2 秒。
func quickClose(t *testing.T) {
	step, delay := closeStep, stdioWaitDelay
	closeStep, stdioWaitDelay = 200*time.Millisecond, 200*time.Millisecond
	t.Cleanup(func() { closeStep, stdioWaitDelay = step, delay })
}

func unixOnly(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("relies on Unix process groups and shell scripts")
	}
}

func writeScript(t *testing.T, dir, name, content string) string {
	t.Helper()
	path := filepath.Join(dir, name)
	if err := os.WriteFile(path, []byte(content), 0o755); err != nil {
		t.Fatal(err)
	}
	return path
}

// ---------- stdio ----------

func TestStdioProbeListsEveryPagePassesEnvAndStripsRuntimeSecrets(t *testing.T) {
	base := append(os.Environ(), "MONKEYAI_DATA_KEY=must-not-leak", "MONKEYAI_ACCESS_TOKEN=nor-this")
	result := runProbe(t, fakeStdio(t, "ok", map[string]string{fakeTool: "configured"}), ProbeOptions{BaseEnv: base})
	expectOK(t, result)
	if got := strings.Join(toolNames(result), ","); got != "read_file,env_configured,secret_stripped" {
		t.Fatalf("tools = %s", got)
	}
	if got := result["tools"].([]map[string]any)[0]["description"]; got != "Read a file" {
		t.Fatalf("description = %v", got)
	}
	if got := result["server"]; !jsonEqual(got, map[string]any{"name": "fake-mcp", "version": "1.2.3"}) {
		t.Fatalf("server = %#v", got)
	}
	stderr, _ := result["stderr"].(string)
	pid := pidIn(t, stderr, "fake-mcp")
	if result["durationMs"].(int64) < 0 {
		t.Fatalf("durationMs = %v", result["durationMs"])
	}
	if runtime.GOOS != "windows" {
		eventually(t, "the server process is gone", func() bool { return !alive(pid) })
	}
}

func jsonEqual(a, b any) bool {
	left, _ := json.Marshal(a)
	right, _ := json.Marshal(b)
	return string(left) == string(right)
}

func TestStdioCommandIsResolvedOnTheChildPath(t *testing.T) {
	unixOnly(t)
	dir := t.TempDir()
	writeScript(t, dir, "monkeyai-fake-mcp", "#!/bin/sh\nexec '"+fakeBinary(t)+"' \"$@\"\n")
	if _, err := exec.LookPath("monkeyai-fake-mcp"); err == nil {
		t.Fatal("the runtime's own PATH must not contain the fixture")
	}
	server := fakeStdio(t, "ok", map[string]string{fakeTool: "x"})
	server.Command = "monkeyai-fake-mcp"
	// 只有子进程的 PATH（登录 shell 补齐后的）里有这个目录：GUI 拉起的运行时就是这样
	result := runProbe(t, server, ProbeOptions{PathOf: func(context.Context) string {
		return os.Getenv("PATH") + string(os.PathListSeparator) + dir
	}})
	expectOK(t, result)

	// 配置的 env 最后叠加：它改了 PATH，就按改过的找
	server.Env["PATH"] = dir + string(os.PathListSeparator) + os.Getenv("PATH")
	expectOK(t, runProbe(t, server, ProbeOptions{}))
}

func TestStdioMissingCommandIsCommandNotFound(t *testing.T) {
	result := runProbe(t, engine.MCPServer{Name: "missing", Transport: "stdio", Command: "monkeyai-no-such-command-xyz"}, ProbeOptions{})
	if message := expectFailure(t, result, "command_not_found"); !strings.Contains(message, "monkeyai-no-such-command-xyz") {
		t.Fatalf("error = %q", message)
	}
	result = runProbe(t, engine.MCPServer{Name: "missing", Transport: "stdio", Command: filepath.Join(t.TempDir(), "nope")}, ProbeOptions{})
	expectFailure(t, result, "command_not_found")
}

func TestStdioServerExitingBeforeTheHandshakeIsProcessExited(t *testing.T) {
	result := runProbe(t, fakeStdio(t, "crash", map[string]string{fakeToken: fixtureToken}), ProbeOptions{})
	expectFailure(t, result, "process_exited")
	if stderr, _ := result["stderr"].(string); !strings.Contains(stderr, "boom token=[REDACTED]") {
		t.Fatalf("stderr = %q", stderr)
	}
	expectNoLeak(t, result, fixtureToken)
}

func TestStdioJSONRPCErrorsAreSurfacedRedacted(t *testing.T) {
	// 剧本名也在配置的 env 里，会被当成凭据抹掉；名字别是错误文本里会出现的词
	result := runProbe(t, fakeStdio(t, "rpc-error", map[string]string{fakeToken: fixtureToken}), ProbeOptions{})
	if message := expectFailure(t, result, "unknown"); message != "MCP error -32000: rejected token=[REDACTED]" {
		t.Fatalf("error = %q", message)
	}
	expectNoLeak(t, result, fixtureToken)
}

func TestStdioSilentServerTimesOutAndIsStopped(t *testing.T) {
	result := runProbe(t, fakeStdio(t, "hang", nil), ProbeOptions{Timeout: 400 * time.Millisecond})
	if message := expectFailure(t, result, "timeout"); message != "no response within 400ms" {
		t.Fatalf("error = %q", message)
	}
	if duration := result["durationMs"].(int64); duration < 400 || duration >= 5000 {
		t.Fatalf("durationMs = %d", duration)
	}
	if runtime.GOOS != "windows" {
		pid := pidIn(t, result["stderr"].(string), "fake-mcp")
		eventually(t, "the server process is gone", func() bool { return !alive(pid) })
	}
}

// 应答和进程退出一起到时，应答算数，不能随机报成 Connection closed。
func TestStdioResponseArrivingWithTheExitStillCounts(t *testing.T) {
	for range 25 {
		result := runProbe(t, fakeStdio(t, "reply-exit", nil), ProbeOptions{})
		expectOK(t, result)
		if got := strings.Join(toolNames(result), ","); got != "read_file" {
			t.Fatalf("tools = %s", got)
		}
	}
}

func TestStdioWriteToAnExitedChildIsProcessExited(t *testing.T) {
	transport, err := newStdioTransport(context.Background(), fakeStdio(t, "crash", nil), ProbeOptions{PathOf: currentPath})
	if err != nil {
		t.Fatal(err)
	}
	defer transport.close()
	if !waitClosed(transport.done, 8*time.Second) {
		t.Fatal("the transport never closed after the child exited")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_, err = transport.request(ctx, "initialize", map[string]any{})
	if got := classify(err, "stdio", transport.closedEarly()); got.code != "process_exited" {
		t.Fatalf("request after exit: %#v", got)
	}
	err = transport.notify(ctx, "notifications/initialized", nil)
	if got := classify(err, "stdio", transport.closedEarly()); got.code != "process_exited" {
		t.Fatalf("notify after exit: %#v", got)
	}
	// 写失败的原始错误（来不及看到退出时）本身也归为进程退出，而不是 unknown 的 "broken pipe"
	writeErrors := []error{&os.PathError{Op: "write", Path: "|1", Err: os.ErrClosed}}
	if runtime.GOOS != "windows" {
		writeErrors = append(writeErrors, &os.PathError{Op: "write", Path: "|1", Err: syscall.EPIPE})
	}
	for _, err := range writeErrors {
		if got := classify(err, "stdio", false); got.code != "process_exited" {
			t.Fatalf("%v: %#v", err, got)
		}
	}
}

// 子进程关了 stdin 但还没退出：写请求先失败，SDK 的做法是让请求挂到传输关闭，归为进程退出，而不是 "broken pipe"。
func TestStdioWriteFailureBeforeTheExitIsSeenIsProcessExited(t *testing.T) {
	result := runProbe(t, fakeStdio(t, "deaf-exit", nil), ProbeOptions{Timeout: 10 * time.Second})
	if message := expectFailure(t, result, "process_exited"); message != "MCP error -32000: Connection closed" {
		t.Fatalf("error = %q", message)
	}
}

// 同上，但确定走到写失败那一步：等子进程关了 stdin 再发请求。写失败不立即报错，挂到传输关闭再报 Connection closed。
func TestStdioWriteFailureWaitsForTheCloseLikeTheSDK(t *testing.T) {
	transport, err := newStdioTransport(context.Background(), fakeStdio(t, "deaf-exit", nil), ProbeOptions{PathOf: currentPath})
	if err != nil {
		t.Fatal(err)
	}
	defer transport.close()
	eventually(t, "the child closed its stdin", func() bool { return strings.Contains(transport.tail.String(), "stdin closed") })
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_, err = transport.request(ctx, "initialize", map[string]any{})
	if err == nil || err.Error() != "MCP error -32000: Connection closed" {
		t.Fatalf("request = %v", err)
	}
	if got := classify(err, "stdio", transport.closedEarly()); got.code != "process_exited" {
		t.Fatalf("classified %#v", got)
	}
}

// 子进程不读 stdin、管道写满：写入不能拖过 ctx，否则整次探测会超出自己的时限。
func TestStdioWritesAreBoundedByTheContext(t *testing.T) {
	quickClose(t)
	transport, err := newStdioTransport(context.Background(), fakeStdio(t, "no-read", nil), ProbeOptions{PathOf: currentPath})
	if err != nil {
		t.Fatal(err)
	}
	defer transport.close()
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	started := time.Now()
	err = transport.send(ctx, &rpcMessage{JSONRPC: "2.0", Method: "notifications/flood", Params: map[string]any{"data": strings.Repeat("x", 4<<20)}})
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("send = %v", err)
	}
	if elapsed := time.Since(started); elapsed > 3*time.Second {
		t.Fatalf("send took %v", elapsed)
	}
}

// 应答已在 ch、done 也已关：无论 select 挑中哪个，都必须交出应答。
func TestAwaitResponsePrefersAResponseThatRacedTheClose(t *testing.T) {
	done := make(chan struct{})
	close(done)
	for range 500 {
		ch := make(chan *rpcMessage, 1)
		ch <- &rpcMessage{JSONRPC: "2.0", ID: json.RawMessage("1"), Result: json.RawMessage(`{"tools":[]}`)}
		result, err := awaitResponse(context.Background(), ch, done)
		if err != nil || string(result) != `{"tools":[]}` {
			t.Fatalf("got %s, %v", result, err)
		}
	}
	if _, err := awaitResponse(context.Background(), make(chan *rpcMessage, 1), done); err == nil || err.Error() != "MCP error -32000: Connection closed" {
		t.Fatalf("no response: %v", err)
	}
}

// 包装进程（sh/npx/uvx）退出后孙进程还占着 stdout：子进程照样回收，不留僵尸；关闭时整组结束，读协程也随之结束。
func TestStdioReapsTheChildWhileAGrandchildHoldsStdout(t *testing.T) {
	unixOnly(t)
	quickClose(t)
	transport, err := newStdioTransport(context.Background(), fakeStdio(t, "wrapper", map[string]string{fakeInner: "stubborn"}), ProbeOptions{PathOf: currentPath})
	if err != nil {
		t.Fatal(err)
	}
	if !waitClosed(transport.reaped, 8*time.Second) {
		t.Fatal("the child was not reaped while its grandchild held stdout")
	}
	grandchild := pidIn(t, transport.tail.String(), "grandchild")
	if !alive(grandchild) {
		t.Fatal("the grandchild should still be running")
	}
	if transport.closedEarly() {
		t.Fatal("stdout is still open: the connection must not count as closed yet")
	}
	started := time.Now()
	// 孙进程不理 stdin 关闭也不理 SIGTERM：要靠发给整个进程组的 SIGKILL
	transport.close()
	if !waitClosed(transport.done, 2*time.Second) {
		t.Fatal("reader and waiter still blocked after close")
	}
	if elapsed := time.Since(started); elapsed > 3*time.Second {
		t.Fatalf("close took %v", elapsed)
	}
	eventually(t, "the grandchild is gone", func() bool { return !alive(grandchild) })
}

// 子进程退出、stdout 关了，只有孙进程还占着 stderr：连接在 stdioWaitDelay 之后算关闭（失败结果尽量带全 stderr，
// 但不无限等），close 照样把整组收掉。
func TestStdioStderrHeldByAGrandchildDelaysTheCloseOnlyBriefly(t *testing.T) {
	unixOnly(t)
	quickClose(t)
	transport, err := newStdioTransport(context.Background(), fakeStdio(t, "wrapper", map[string]string{fakeInner: "stubborn", fakeStderr: "1"}), ProbeOptions{PathOf: currentPath})
	if err != nil {
		t.Fatal(err)
	}
	if !waitClosed(transport.reaped, 8*time.Second) {
		t.Fatal("the child was not reaped")
	}
	reaped := time.Now()
	if !waitClosed(transport.done, 3*time.Second) {
		t.Fatal("the connection never closed while only stderr was held")
	}
	if waited := time.Since(reaped); waited < 100*time.Millisecond {
		t.Fatalf("closed %v after the exit: stderr got no grace", waited)
	}
	if !transport.closedEarly() {
		t.Fatal("the connection should count as closed")
	}
	grandchild := pidIn(t, transport.tail.String(), "grandchild")
	started := time.Now()
	transport.close()
	if elapsed := time.Since(started); elapsed > 3*time.Second {
		t.Fatalf("close took %v", elapsed)
	}
	eventually(t, "the grandchild holding stderr is gone", func() bool { return !alive(grandchild) })
}

// 占着管道的进程逃出了进程组（setsid）：信号够不着它，close 也要在预算内结束，读协程不能一直挂着。
func TestStdioCloseStopsReadingPipesHeldOutsideTheGroup(t *testing.T) {
	unixOnly(t)
	quickClose(t)
	transport, err := newStdioTransport(context.Background(), fakeStdio(t, "wrapper", map[string]string{fakeInner: "stubborn", fakeDetach: "1"}), ProbeOptions{PathOf: currentPath})
	if err != nil {
		t.Fatal(err)
	}
	if !waitClosed(transport.reaped, 8*time.Second) {
		t.Fatal("the child was not reaped")
	}
	grandchild := pidIn(t, transport.tail.String(), "grandchild")
	t.Cleanup(func() {
		if process, err := os.FindProcess(grandchild); err == nil {
			_ = process.Kill()
		}
	})
	started := time.Now()
	transport.close()
	if elapsed := time.Since(started); elapsed > 3*time.Second {
		t.Fatalf("close took %v", elapsed)
	}
	if !waitClosed(transport.done, 2*time.Second) {
		t.Fatal("the reader is still blocked on a pipe held outside the process group")
	}
	if !alive(grandchild) {
		t.Fatal("a detached process is out of reach of group signals; the test premise is broken")
	}
}

// 包装进程退出、孙进程接着服务：只要 stdout 还开着连接就还在（Node 的 'close' 要等标准流都关了），握手照常完成。
func TestStdioWrapperWhoseGrandchildServesStillWorks(t *testing.T) {
	unixOnly(t)
	quickClose(t)
	result := runProbe(t, fakeStdio(t, "wrapper", map[string]string{fakeInner: "slow", fakeTool: "inner"}), ProbeOptions{Timeout: 10 * time.Second})
	expectOK(t, result)
	if got := strings.Join(toolNames(result), ","); got != "read_file,env_inner,secret_stripped" {
		t.Fatalf("tools = %s", got)
	}
}

func TestStdioCloseEscalatesToSIGKILL(t *testing.T) {
	unixOnly(t)
	quickClose(t)
	started := time.Now()
	result := runProbe(t, fakeStdio(t, "stubborn", nil), ProbeOptions{Timeout: 300 * time.Millisecond})
	expectFailure(t, result, "timeout")
	if elapsed := time.Since(started); elapsed > 4*time.Second {
		t.Fatalf("probe with close took %v", elapsed)
	}
	pid := pidIn(t, result["stderr"].(string), "fake-mcp")
	eventually(t, "the server process is gone", func() bool { return !alive(pid) })
}

// ---------- 环境与命令查找 ----------

func TestEnvironmentNamesFoldCaseOnWindows(t *testing.T) {
	saved := envNamesFoldCase
	t.Cleanup(func() { envNamesFoldCase = saved })

	envNamesFoldCase = true
	base := []string{`=C:=C:\work`, `Path=C:\Windows`, "monkeyai_data_key=secret", "Keep=1"}
	if got := lookupEnv(base, "PATH"); got != `C:\Windows` {
		t.Fatalf("PATH = %q", got)
	}
	if got := lookupEnv(base, "=c:"); got != `C:\work` {
		t.Fatalf("=C: = %q", got)
	}
	env := withEnv(stripRuntimeSecrets(base), "PATH", `C:\Windows;C:\tools`)
	if want := []string{`=C:=C:\work`, "Keep=1", `PATH=C:\Windows;C:\tools`}; !slices.Equal(env, want) {
		t.Fatalf("env = %q", env)
	}
	if got := lookupEnv(env, "Path"); got != `C:\Windows;C:\tools` {
		t.Fatalf("Path = %q", got)
	}

	envNamesFoldCase = false
	if got := lookupEnv(base, "PATH"); got != "" {
		t.Fatalf("case-sensitive PATH = %q", got)
	}
	if got := withEnv(base, "PATH", "/bin"); len(got) != len(base)+1 {
		t.Fatalf("case-sensitive withEnv = %q", got)
	}
}

func TestLookCommandSearchesTheGivenPathWithExtensions(t *testing.T) {
	dir := t.TempDir()
	writeScript(t, dir, "tool.cmd", "#!/bin/sh\n")
	writeScript(t, dir, "plain", "#!/bin/sh\n")
	if err := os.WriteFile(filepath.Join(dir, "noexec"), []byte("#!/bin/sh\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	list := strings.Join([]string{filepath.Join(dir, "missing-dir"), "", dir}, string(os.PathListSeparator))
	windowsExts := []string{".com", ".exe", ".bat", ".cmd"}
	for _, c := range []struct {
		file string
		exts []string
		want string
	}{
		{"tool", windowsExts, filepath.Join(dir, "tool.cmd")},
		{"tool.cmd", windowsExts, filepath.Join(dir, "tool.cmd")},
		{"plain", nil, filepath.Join(dir, "plain")},
		{filepath.Join(dir, "plain"), nil, filepath.Join(dir, "plain")},
	} {
		got, err := lookCommandIn(c.file, list, c.exts)
		if err != nil || got != c.want {
			t.Fatalf("lookCommandIn(%q) = %q, %v", c.file, got, err)
		}
	}
	missing := []string{"nothing"}
	if runtime.GOOS != "windows" {
		missing = append(missing, "noexec")
	}
	for _, file := range missing {
		if _, err := lookCommandIn(file, list, windowsExts[:0]); !errors.Is(err, exec.ErrNotFound) {
			t.Fatalf("lookCommandIn(%q) err = %v", file, err)
		}
	}
	if got, err := lookCommand("plain", []string{"PATH=" + dir}); err != nil || got != filepath.Join(dir, "plain") {
		t.Fatalf("lookCommand = %q, %v", got, err)
	}
	// 与 exec.LookPath 一样，不从当前目录隐式找命令
	t.Chdir(dir)
	if _, err := lookCommandIn("plain", ".", nil); !errors.Is(err, exec.ErrDot) {
		t.Fatalf("relative PATH entry: %v", err)
	}
}

// ---------- 凭据 ----------

func TestSecretValuesMatchTheTSVectorAndCoverEncodedQueryValues(t *testing.T) {
	// 与 mcp-probe.test.ts 同一组输入
	secrets := SecretValues(engine.MCPServer{Name: "svc", Transport: "streamable-http", URL: "https://host/mcp?api_key=qs-secret-value&empty=", Headers: map[string]string{"Authorization": "Bearer hdr-token", "X-Key": "k"}, Env: map[string]string{"A": "env-secret", "B": "", "C": "abc"}})
	if want := []string{"Bearer hdr-token", "qs-secret-value", "env-secret", "hdr-token"}; !slices.Equal(secrets, want) {
		t.Fatalf("secrets = %q", secrets)
	}
	if got := RedactSecrets("Bearer hdr-token failed, key=qs-secret-value abc k", secrets); got != "[REDACTED] failed, key=[REDACTED] abc k" {
		t.Fatalf("redacted = %q", got)
	}

	secrets = SecretValues(engine.MCPServer{Name: "svc", Transport: "streamable-http", URL: "https://host/mcp?token=abcd%2Bef12&q=a+b+c+d"})
	for _, value := range []string{"abcd%2Bef12", "abcd+ef12", "a+b+c+d", "a b c d"} {
		if !slices.Contains(secrets, value) {
			t.Fatalf("%q missing from %q", value, secrets)
		}
	}
	if got := RedactSecrets(`Post "https://host/mcp?token=abcd%2Bef12": refused; echoed abcd+ef12`, secrets); strings.Contains(got, "abcd") {
		t.Fatalf("redacted = %q", got)
	}
}

// ---------- Streamable HTTP ----------

type seenRequest struct {
	method string
	params map[string]any
	header http.Header
}

// mcpFixture 是最小的 streamable HTTP MCP 服务端：POST 回 JSON（或 SSE 且回完不关流），其它方法 405；记下每个请求。
type mcpFixture struct {
	url string
	// token 非空时要求 Authorization: Bearer <token>，不对就 401 并把收到的值写进正文
	token string
	sse   bool
	// override 返回某个方法的结果；第二个返回值为 false 时用默认结果
	override func(method string) (any, bool)
	stop     chan struct{}
	mu       sync.Mutex
	seen     []seenRequest
}

func newMCPFixture(t *testing.T, configure func(*mcpFixture)) *mcpFixture {
	t.Helper()
	fixture := &mcpFixture{stop: make(chan struct{})}
	if configure != nil {
		configure(fixture)
	}
	server := httptest.NewServer(http.HandlerFunc(fixture.serve))
	t.Cleanup(server.Close)
	t.Cleanup(func() { close(fixture.stop) })
	fixture.url = server.URL + "/mcp"
	return fixture
}

func (f *mcpFixture) requests() []seenRequest {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]seenRequest(nil), f.seen...)
}

func (f *mcpFixture) serve(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	var message struct {
		ID     json.RawMessage `json:"id"`
		Method string          `json:"method"`
		Params map[string]any  `json:"params"`
	}
	_ = json.NewDecoder(r.Body).Decode(&message)
	f.mu.Lock()
	f.seen = append(f.seen, seenRequest{method: message.Method, params: message.Params, header: r.Header.Clone()})
	f.mu.Unlock()
	if f.token != "" && r.Header.Get("Authorization") != "Bearer "+f.token {
		w.Header().Set("Content-Type", "text/plain")
		w.WriteHeader(http.StatusUnauthorized)
		fmt.Fprintf(w, "rejected credential %s", r.Header.Get("Authorization"))
		return
	}
	if len(message.ID) == 0 {
		w.WriteHeader(http.StatusAccepted)
		return
	}
	var result any
	overridden := false
	if f.override != nil {
		result, overridden = f.override(message.Method)
	}
	if !overridden {
		switch message.Method {
		case "initialize":
			result = map[string]any{"protocolVersion": message.Params["protocolVersion"], "capabilities": map[string]any{"tools": map[string]any{}}, "serverInfo": map[string]any{"name": "http-fixture", "version": "2.0.0"}}
		case "tools/list":
			result = map[string]any{"tools": []any{toolEntry("search", "Search documents")}}
		}
	}
	response := map[string]any{"jsonrpc": "2.0", "id": message.ID, "result": result}
	if result == nil {
		response = map[string]any{"jsonrpc": "2.0", "id": message.ID, "error": map[string]any{"code": -32601, "message": "Method not found"}}
	}
	data, _ := json.Marshal(response)
	if !f.sse {
		w.Header().Set("Content-Type", "Application/JSON; charset=utf-8")
		_, _ = w.Write(data)
		return
	}
	w.Header().Set("Content-Type", "Text/Event-Stream; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	// 预备事件（只有 id）、注释、解析不了的 data、服务器的通知都要跳过；应答的 JSON 拆成两行 data，行尾用 CRLF
	fmt.Fprint(w, "id: prime-1\n\n: keep-alive\n\nevent: message\ndata: not json\n\n")
	fmt.Fprint(w, "data: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/message\",\"params\":{\"level\":\"info\"}}\n\n")
	fmt.Fprint(w, "event: message\r\ndata: "+strings.Replace(string(data), ",", ",\r\ndata: ", 1)+"\r\n\r\n")
	w.(http.Flusher).Flush()
	// 应答之后流不关：客户端拿到应答就该返回，不能等流结束
	select {
	case <-r.Context().Done():
	case <-f.stop:
	}
}

func remote(url string, headers map[string]string) engine.MCPServer {
	return engine.MCPServer{Name: "remote", Transport: "streamable-http", URL: url, Headers: headers}
}

func TestHTTPProbeNegotiatesTheVersionAndSendsConfiguredHeaders(t *testing.T) {
	fixture := newMCPFixture(t, func(f *mcpFixture) {
		f.token = fixtureToken
		// 服务器选了一个比提出的旧、但 SDK 支持的版本
		f.override = func(method string) (any, bool) {
			if method != "initialize" {
				return nil, false
			}
			return map[string]any{"protocolVersion": "2025-06-18", "capabilities": map[string]any{}, "serverInfo": map[string]any{"name": "http-fixture", "version": "2.0.0"}}, true
		}
	})
	result := runProbe(t, remote(fixture.url, map[string]string{"Authorization": "Bearer " + fixtureToken, "X-Team": "docs"}), ProbeOptions{})
	expectOK(t, result)
	if !jsonEqual(result["tools"], []map[string]any{{"name": "search", "description": "Search documents"}}) {
		t.Fatalf("tools = %#v", result["tools"])
	}
	if !jsonEqual(result["server"], map[string]any{"name": "http-fixture", "version": "2.0.0"}) {
		t.Fatalf("server = %#v", result["server"])
	}
	seen := fixture.requests()
	var methods []string
	for _, request := range seen {
		methods = append(methods, request.method)
	}
	if got := strings.Join(methods, ","); got != "initialize,notifications/initialized,tools/list" {
		t.Fatalf("methods = %s", got)
	}
	if got := seen[0].params["protocolVersion"]; got != latestProtocolVersion || latestProtocolVersion != "2025-11-25" {
		t.Fatalf("offered protocol version = %v", got)
	}
	// 握手之前不带版本头，之后带协商出的版本
	if got := seen[0].header.Values("Mcp-Protocol-Version"); len(got) != 0 {
		t.Fatalf("initialize carried MCP-Protocol-Version %q", got)
	}
	for _, request := range seen[1:] {
		if got := request.header.Get("Mcp-Protocol-Version"); got != "2025-06-18" {
			t.Fatalf("%s carried MCP-Protocol-Version %q", request.method, got)
		}
	}
	for _, request := range seen {
		if request.header.Get("Authorization") != "Bearer "+fixtureToken || request.header.Get("X-Team") != "docs" {
			t.Fatalf("%s headers = %v", request.method, request.header)
		}
		if got := request.header.Get("Accept"); got != "application/json, text/event-stream" {
			t.Fatalf("Accept = %q", got)
		}
	}
	// 第一页与通知都不带 params，同 SDK
	if seen[1].params != nil || seen[2].params != nil {
		t.Fatalf("params = %v / %v", seen[1].params, seen[2].params)
	}
}

func TestHTTPProbeReturnsAsSoonAsTheSSEResponseArrives(t *testing.T) {
	fixture := newMCPFixture(t, func(f *mcpFixture) { f.sse = true })
	result := runProbe(t, remote(fixture.url, nil), ProbeOptions{Timeout: 10 * time.Second})
	expectOK(t, result)
	if duration := result["durationMs"].(int64); duration > 5000 {
		t.Fatalf("waited for the stream to close: %dms", duration)
	}
	if got := strings.Join(toolNames(result), ","); got != "search" {
		t.Fatalf("tools = %s", got)
	}
}

func TestHTTPUnauthorizedShowsTheRedactedResponseBody(t *testing.T) {
	fixture := newMCPFixture(t, func(f *mcpFixture) { f.token = fixtureToken })
	wrong := "wrong-" + fixtureToken
	result := runProbe(t, remote(fixture.url, map[string]string{"Authorization": "Bearer " + wrong}), ProbeOptions{})
	// 服务端把收到的请求头原样写进了响应正文：状态码和正文要在，凭据不能在
	if message := expectFailure(t, result, "unauthorized"); message != "HTTP 401: Streamable HTTP error: Error POSTing to endpoint: rejected credential [REDACTED]" {
		t.Fatalf("error = %q", message)
	}
	expectNoLeak(t, result, wrong)
}

func TestHTTPErrorBodyIsRedactedBeforeItIsTruncated(t *testing.T) {
	secret := "sk-truncation-secret-123456"
	body := strings.Repeat("x", maxErrorBodyChars-5) + secret + strings.Repeat("y", 5000)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadGateway)
		_, _ = io.WriteString(w, body)
	}))
	t.Cleanup(server.Close)
	result := runProbe(t, remote(server.URL+"/mcp", map[string]string{"X-Api-Key": secret}), ProbeOptions{})
	message := expectFailure(t, result, "http_error")
	prefix := "HTTP 502: Streamable HTTP error: Error POSTing to endpoint: "
	if !strings.HasPrefix(message, prefix) {
		t.Fatalf("error = %.120q", message)
	}
	excerpt := strings.TrimPrefix(message, prefix)
	if text.CodePointLength(excerpt) != maxErrorBodyChars+1 || !strings.HasSuffix(excerpt, "[REDA…") {
		t.Fatalf("excerpt (%d code points) ends with %q", text.CodePointLength(excerpt), excerpt[len(excerpt)-20:])
	}
	if strings.Contains(message, "sk-tr") {
		t.Fatal("truncation left part of the secret behind")
	}
}

func TestHTTPConnectionFailuresKeepTheURLOutOfTheError(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	address := listener.Addr().String()
	_ = listener.Close()
	result := runProbe(t, remote("http://"+address+"/mcp?token=abcd%2Bef12", nil), ProbeOptions{})
	message := expectFailure(t, result, "connection_refused")
	for _, fragment := range []string{"abcd", "token", "/mcp"} {
		if strings.Contains(message, fragment) {
			t.Fatalf("error %q contains %q", message, fragment)
		}
	}
}

func TestHTTPTLSFailuresAreConnectionRefused(t *testing.T) {
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	server.Config.ErrorLog = log.New(io.Discard, "", 0)
	server.StartTLS()
	t.Cleanup(server.Close)
	result := runProbe(t, remote(server.URL+"/mcp", nil), ProbeOptions{})
	if message := expectFailure(t, result, "connection_refused"); !strings.Contains(message, "certificate") {
		t.Fatalf("error = %q", message)
	}
}

func TestHTTPHandshakeIsAsStrictAsTheSDK(t *testing.T) {
	info := map[string]any{"name": "x", "version": "1"}
	for _, c := range []struct {
		name   string
		result map[string]any
		want   string
	}{
		{"unsupported version", map[string]any{"protocolVersion": "1999-01-01", "capabilities": map[string]any{}, "serverInfo": info}, "Server's protocol version is not supported: 1999-01-01"},
		{"no protocol version", map[string]any{"capabilities": map[string]any{}, "serverInfo": info}, "invalid initialize result: protocolVersion is required"},
		{"no capabilities", map[string]any{"protocolVersion": latestProtocolVersion, "serverInfo": info}, "invalid initialize result: capabilities must be an object"},
		{"no serverInfo", map[string]any{"protocolVersion": latestProtocolVersion, "capabilities": map[string]any{}}, "invalid initialize result: serverInfo must be an object"},
		{"serverInfo without version", map[string]any{"protocolVersion": latestProtocolVersion, "capabilities": map[string]any{}, "serverInfo": map[string]any{"name": "x"}}, "invalid initialize result: serverInfo requires a name and a version"},
	} {
		t.Run(c.name, func(t *testing.T) {
			fixture := newMCPFixture(t, func(f *mcpFixture) {
				f.override = func(method string) (any, bool) { return c.result, method == "initialize" }
			})
			result := runProbe(t, remote(fixture.url, nil), ProbeOptions{})
			if message := expectFailure(t, result, "protocol_error"); message != c.want {
				t.Fatalf("error = %q", message)
			}
			if seen := fixture.requests(); len(seen) != 1 {
				t.Fatalf("kept talking after a bad handshake: %d requests", len(seen))
			}
		})
	}
}

func TestHTTPUnexpectedContentTypeIsProtocolError(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = io.WriteString(w, "<html></html>")
	}))
	t.Cleanup(server.Close)
	result := runProbe(t, remote(server.URL+"/mcp", nil), ProbeOptions{})
	if message := expectFailure(t, result, "protocol_error"); message != "Streamable HTTP error: Unexpected content type: text/html; charset=utf-8" {
		t.Fatalf("error = %q", message)
	}
}

func TestMediaTypeIgnoresCaseAndParameters(t *testing.T) {
	for header, want := range map[string]string{
		"Text/Event-Stream; charset=utf-8": "text/event-stream",
		"application/json":                 "application/json",
		"application/json;":                "application/json",
		"application/json; charset=":       "application/json",
		"text/plain; a=application/json":   "text/plain",
		"application/json, text/html":      "",
		"":                                 "",
	} {
		if got := mediaType(header); got != want {
			t.Fatalf("mediaType(%q) = %q, want %q", header, got, want)
		}
	}
}

func TestReadEventStream(t *testing.T) {
	answer := `{"jsonrpc":"2.0","id":7,"result":{"ok":true}}`
	for name, stream := range map[string]string{
		"lone CR line endings": "data: " + answer + "\r\r",
		"id as a string":       "data: {\"jsonrpc\":\"2.0\",\"id\":\"7\",\"result\":{}}\n\n",
		"after other events":   "\uFEFFevent: endpoint\ndata: " + answer + "\n\ndata:\n\ndata: " + strings.Replace(answer, "7", "6", 1) + "\n\ndata: " + answer + "\n\n",
	} {
		message, err := readEventStream(strings.NewReader(stream), 7)
		if err != nil || !message.answers(7) {
			t.Fatalf("%s: %v %#v", name, err, message)
		}
	}
	for name, stream := range map[string]string{
		"other id":             "data: " + strings.Replace(answer, "7", "8", 1) + "\n\n",
		"other event type":     "event: endpoint\ndata: " + answer + "\n\n",
		"unterminated event":   "data: " + answer,
		"only a priming event": "id: 1\n\n",
	} {
		var protocol *protocolError
		if _, err := readEventStream(strings.NewReader(stream), 7); !errors.As(err, &protocol) {
			t.Fatalf("%s: %v", name, err)
		}
	}
}

// ---------- 归类与登录 shell ----------

func TestClassifyMatchesTheTSCodes(t *testing.T) {
	cases := []struct {
		err         error
		kind        string
		closedEarly bool
		want        string
	}{
		{&fetchError{err: x509.UnknownAuthorityError{}}, "streamable-http", false, "connection_refused"},
		{&fetchError{err: &net.OpError{Op: "dial", Net: "tcp", Err: errors.New("connect: connection refused")}}, "streamable-http", false, "connection_refused"},
		{&fetchError{err: context.DeadlineExceeded}, "streamable-http", false, "timeout"},
		// 文本里没有任何连接错误的字样：只能靠 "fetch failed" 这一层归类（TS 同样归为 connection_refused）
		{&fetchError{err: errors.New("stopped after 10 redirects")}, "streamable-http", false, "connection_refused"},
		{&httpStatusError{status: -1, message: "Streamable HTTP error: Unexpected content type: text/html"}, "streamable-http", false, "protocol_error"},
		{&httpStatusError{status: 403, message: "nope"}, "streamable-http", false, "unauthorized"},
		{&httpStatusError{status: 500, message: "boom"}, "streamable-http", false, "http_error"},
		{connectionClosed(), "stdio", false, "process_exited"},
		{connectionClosed(), "streamable-http", false, "unknown"},
		{&rpcError{code: -32000, message: "rejected"}, "stdio", false, "unknown"},
		{&rpcError{code: -32000, message: "rejected"}, "stdio", true, "process_exited"},
		{&rpcError{code: -32001, message: "Request timed out"}, "stdio", false, "timeout"},
		{&exec.Error{Name: "npx", Err: exec.ErrNotFound}, "stdio", false, "command_not_found"},
		{&protocolError{message: "invalid initialize result: x"}, "stdio", false, "protocol_error"},
	}
	for _, c := range cases {
		if got := classify(c.err, c.kind, c.closedEarly); got.code != c.want {
			t.Fatalf("classify(%v, %s, %v) = %s, want %s", c.err, c.kind, c.closedEarly, got.code, c.want)
		}
	}
	if got := connectionClosed().Error(); got != "MCP error -32000: Connection closed" {
		t.Fatalf("connection closed = %q", got)
	}
}

func TestLoginShellCaptureDoesNotWaitForBackgroundJobs(t *testing.T) {
	unixOnly(t)
	// profile 里留在后台的进程一直占着 stdout：shell 打印完退出了，就不该再等它
	shell := writeScript(t, t.TempDir(), "login-shell", "#!/bin/sh\nsleep 5 &\nprintf 'noise\\n__MONKEYAI_PATH__/fake/login/bin:/usr/bin__MONKEYAI_PATH__'\n")
	started := time.Now()
	if got := captureLoginShellPath(shell, 5*time.Second); got != "/fake/login/bin:/usr/bin" {
		t.Fatalf("PATH = %q", got)
	}
	if elapsed := time.Since(started); elapsed > 3*time.Second {
		t.Fatalf("capture took %v", elapsed)
	}
}

func TestLoginShellCaptureGivesUpAtTheLimit(t *testing.T) {
	unixOnly(t)
	// 卡住的 profile：到点连同它拉起的进程一起结束——只结束 shell 的话，占着 stdout 的 sleep 会活下来
	dir := t.TempDir()
	pidFile := filepath.Join(dir, "sleep.pid")
	shell := writeScript(t, dir, "login-shell", "#!/bin/sh\nsleep 30 &\necho $! > '"+pidFile+"'\nwait\n")
	started := time.Now()
	if got := captureLoginShellPath(shell, 300*time.Millisecond); got != "" {
		t.Fatalf("PATH = %q", got)
	}
	if elapsed := time.Since(started); elapsed > 3*time.Second {
		t.Fatalf("capture took %v", elapsed)
	}
	data, err := os.ReadFile(pidFile)
	if err != nil {
		t.Fatal(err)
	}
	sleeper, err := strconv.Atoi(strings.TrimSpace(string(data)))
	if err != nil {
		t.Fatal(err)
	}
	eventually(t, "the profile's background process is gone", func() bool { return !alive(sleeper) })
}
