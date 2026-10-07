package discovery

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/text"
)

// 本机 MCP 的连接测试：不经引擎，运行时自己按同一份配置做一次 initialize → tools/list 握手。
// 引擎没有脱离会话的探测方法，而开会话又要模型和上下文；这里只回答"这条配置能不能连上、有哪些工具"。
// 与引擎保持一致的地方：stdio 继承完整进程环境并叠加配置的 env、用登录 shell 的 PATH 找命令、每台服务器 30 秒上限、
// 错误文本里抹掉配置里的凭据值。

// ProbeOptions 是一次探测的可选项。
type ProbeOptions struct {
	// Timeout 是整次测试的上限；引擎每台服务器的连接上限也是 30 秒
	Timeout    time.Duration
	ClientInfo *ClientInfo
	// BaseEnv 是 stdio 子进程环境的底，缺省为当前进程环境；测试用来固定
	BaseEnv []string
	// PathOf 是 stdio 子进程的 PATH 来源，缺省是当前 PATH 并上登录 shell 的 PATH；测试注入
	PathOf func(ctx context.Context) string
}

// ClientInfo 是握手时报给服务器的客户端身份。
type ClientInfo struct {
	Name    string `json:"name"`
	Version string `json:"version"`
}

const (
	probeTimeout = 30 * time.Second
	// 关闭传输（stdio 要等子进程退出：stdin 关闭 → SIGTERM → SIGKILL）的预算
	closeTimeout        = 6 * time.Second
	stderrTailChars     = 4000
	maxTools            = 1000
	maxDescriptionChars = 1000
	redacted            = "[REDACTED]"
	// 太短的值不当凭据：把 "k" 从错误文本里抹掉只会把 "key" 变成乱码，真正的令牌不会只有两三个字符
	minSecretChars  = 4
	protocolVersion = "2025-06-18"
	loginShellLimit = 5 * time.Second
	pathMarker      = "__MONKEYAI_PATH__"
)

type probeTimeoutError struct{ ms int64 }

func (e *probeTimeoutError) Error() string { return fmt.Sprintf("no response within %dms", e.ms) }

// httpStatusError 是 HTTP 传输上非 2xx 的应答。
type httpStatusError struct {
	status  int
	message string
}

func (e *httpStatusError) Error() string { return e.message }

type protocolError struct{ message string }

func (e *protocolError) Error() string { return e.message }

var nameForbidden = regexp.MustCompile(`[\s/]`)

// ValidateProbeTarget 与引擎 ResolveConfig 相同的形状要求：名字、传输方式、命令或地址。
func ValidateProbeTarget(server engine.MCPServer) error {
	name := server.Name
	if name == "" || nameForbidden.MatchString(name) || strings.Contains(name, "__") {
		return errors.New("MCP names must be nonempty without spaces, slashes or double underscores")
	}
	switch server.Transport {
	case "stdio":
		if strings.TrimSpace(server.Command) == "" {
			return fmt.Errorf("MCP server %q requires a command", name)
		}
		return nil
	case "streamable-http":
		parsed, err := url.Parse(server.URL)
		if err != nil || parsed.Scheme == "" {
			return fmt.Errorf("MCP server %q requires a valid HTTP URL", name)
		}
		if (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" || parsed.User != nil {
			return fmt.Errorf("MCP server %q requires a valid HTTP URL without embedded credentials", name)
		}
		return nil
	}
	return fmt.Errorf("MCP server %q has invalid transport", name)
}

// SecretValues 是配置里所有可能是凭据的值：env 与 header 的值、Bearer 后面的令牌、URL 查询参数的值；长的先抹，免得短的先把长的切碎。
func SecretValues(server engine.MCPServer) []string {
	values := map[string]bool{}
	add := func(value string) {
		if len(value) >= minSecretChars {
			values[value] = true
		}
	}
	for _, value := range server.Env {
		add(value)
	}
	for name, value := range server.Headers {
		add(value)
		if strings.EqualFold(name, "authorization") {
			parts := strings.Fields(value)
			if len(parts) >= 2 {
				add(strings.Join(parts[1:], " "))
			}
		}
	}
	if server.URL != "" {
		if parsed, err := url.Parse(server.URL); err == nil {
			for _, list := range parsed.Query() {
				for _, value := range list {
					add(value)
				}
			}
		}
	}
	out := make([]string, 0, len(values))
	for value := range values {
		out = append(out, value)
	}
	sort.SliceStable(out, func(i, j int) bool {
		if len(out[i]) != len(out[j]) {
			return len(out[i]) > len(out[j])
		}
		return out[i] < out[j]
	})
	return out
}

// RedactSecrets 把凭据值从文本里抹掉。
func RedactSecrets(value string, secrets []string) string {
	for _, secret := range secrets {
		value = strings.ReplaceAll(value, secret, redacted)
	}
	return value
}

// ---------- 子进程环境 ----------

// stripRuntimeSecrets：运行时自己的凭据不能进入任何子进程及它们再拉起的工具（不变量 5）。
func stripRuntimeSecrets(env []string) []string {
	out := make([]string, 0, len(env))
	for _, entry := range env {
		name := entry
		if index := strings.IndexByte(entry, '='); index >= 0 {
			name = entry[:index]
		}
		secret := false
		for _, forbidden := range engine.RuntimeSecretEnv {
			if name == forbidden {
				secret = true
			}
		}
		if !secret {
			out = append(out, entry)
		}
	}
	return out
}

// unionPath 只追加，不改顺序：现有目录保持原位，快照里多出来的目录接在后面。
func unionPath(base, extra string) string {
	have := map[string]bool{}
	for _, dir := range filepath.SplitList(base) {
		have[dir] = true
	}
	merged := base
	for _, dir := range filepath.SplitList(extra) {
		if dir == "" || have[dir] {
			continue
		}
		have[dir] = true
		if merged == "" {
			merged = dir
		} else {
			merged += string(os.PathListSeparator) + dir
		}
	}
	return merged
}

var loginPath struct {
	once  sync.Once
	value string
}

// loginShellPath：图形界面拉起的进程继承的是系统默认 PATH，rc 文件里的 nvm / pyenv / homebrew 目录都不在。
// 引擎会用登录 shell 的 PATH 补齐再去找 MCP 命令；探测走同一条规则。只跑 -l 不跑 -i：profile 里有 PATH，
// rc 的交互式初始化不需要，也避免触发 macOS 的目录访问授权弹窗。Windows 的图形进程本来就有完整用户环境，不处理。
func loginShellPath() string {
	loginPath.once.Do(func() {
		shell := os.Getenv("SHELL")
		if runtime.GOOS == "windows" || shell == "" {
			return
		}
		ctx, cancel := context.WithTimeout(context.Background(), loginShellLimit)
		defer cancel()
		command := exec.CommandContext(ctx, shell, "-l", "-c", `printf '\n`+pathMarker+`%s`+pathMarker+`' "$PATH"`)
		output, err := command.Output()
		if err != nil {
			return
		}
		// rc 文件可能往 stdout 打杂音，只认标记之间的那一段
		match := regexp.MustCompile(regexp.QuoteMeta(pathMarker) + `([\s\S]*?)` + regexp.QuoteMeta(pathMarker)).FindSubmatch(output)
		if match != nil {
			loginPath.value = strings.TrimSpace(string(match[1]))
		}
	})
	return loginPath.value
}

// repairedPath 是子进程的 PATH：当前值在前，登录 shell 里多出来的目录接在后面。
func repairedPath(current string) string {
	if login := loginShellPath(); login != "" {
		return unionPath(current, login)
	}
	return current
}

func lookupEnv(env []string, name string) string {
	for _, entry := range env {
		if strings.HasPrefix(entry, name+"=") {
			return entry[len(name)+1:]
		}
	}
	return ""
}

func withEnv(env []string, overrides map[string]string) []string {
	out := make([]string, 0, len(env)+len(overrides))
	for _, entry := range env {
		name := entry
		if index := strings.IndexByte(entry, '='); index >= 0 {
			name = entry[:index]
		}
		if _, replaced := overrides[name]; !replaced {
			out = append(out, entry)
		}
	}
	keys := make([]string, 0, len(overrides))
	for name := range overrides {
		keys = append(keys, name)
	}
	sort.Strings(keys)
	for _, name := range keys {
		out = append(out, name+"="+overrides[name])
	}
	return out
}

// ---------- 最小 MCP 客户端 ----------

type rpcMessage struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method,omitempty"`
	Params  any             `json:"params,omitempty"`
	Result  json.RawMessage `json:"result,omitempty"`
	Error   *struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
	} `json:"error,omitempty"`
}

// transport 是能发请求、收应答的一条连接。
type transport interface {
	// request 发一个请求并等它的应答结果
	request(ctx context.Context, method string, params any) (json.RawMessage, error)
	// notify 发一条通知
	notify(ctx context.Context, method string, params any) error
	close()
	// closedEarly：握手没完连接就断了（stdio 子进程退出）
	closedEarly() bool
}

type stdioTransport struct {
	command *exec.Cmd
	stdin   io.WriteCloser
	mu      sync.Mutex
	pending map[int64]chan *rpcMessage
	next    int64
	done    chan struct{}
	exited  bool
	stderr  *tailBuffer
}

type tailBuffer struct {
	mu   sync.Mutex
	text string
}

func (t *tailBuffer) Write(p []byte) (int, error) {
	t.mu.Lock()
	t.text += string(p)
	if runes := []rune(t.text); len(runes) > stderrTailChars {
		t.text = string(runes[len(runes)-stderrTailChars:])
	}
	t.mu.Unlock()
	return len(p), nil
}

func (t *tailBuffer) String() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.text
}

func newStdioTransport(ctx context.Context, server engine.MCPServer, opts ProbeOptions) (*stdioTransport, error) {
	base := opts.BaseEnv
	if base == nil {
		base = os.Environ()
	}
	base = stripRuntimeSecrets(base)
	var path string
	if opts.PathOf != nil {
		path = opts.PathOf(ctx)
	} else {
		path = repairedPath(lookupEnv(base, "PATH"))
	}
	overrides := map[string]string{"PATH": path}
	for name, value := range server.Env {
		overrides[name] = value
	}
	command := exec.Command(server.Command, server.Args...)
	command.Env = withEnv(base, overrides)
	command.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	stdin, err := command.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := command.StdoutPipe()
	if err != nil {
		return nil, err
	}
	tail := &tailBuffer{}
	command.Stderr = tail
	if err := command.Start(); err != nil {
		return nil, err
	}
	t := &stdioTransport{command: command, stdin: stdin, pending: map[int64]chan *rpcMessage{}, done: make(chan struct{}), stderr: tail}
	go t.read(stdout)
	return t, nil
}

func (t *stdioTransport) read(stdout io.Reader) {
	scanner := bufio.NewScanner(stdout)
	scanner.Buffer(make([]byte, 0, 64*1024), 16*1024*1024)
	for scanner.Scan() {
		line := bytes.TrimSpace(scanner.Bytes())
		if len(line) == 0 {
			continue
		}
		var message rpcMessage
		if err := json.Unmarshal(line, &message); err != nil || len(message.ID) == 0 || message.Method != "" {
			continue
		}
		var id int64
		if err := json.Unmarshal(message.ID, &id); err != nil {
			continue
		}
		t.mu.Lock()
		ch := t.pending[id]
		delete(t.pending, id)
		t.mu.Unlock()
		if ch != nil {
			ch <- &message
		}
	}
	_ = t.command.Wait()
	t.mu.Lock()
	t.exited = true
	t.mu.Unlock()
	close(t.done)
}

func (t *stdioTransport) send(message *rpcMessage) error {
	data, err := json.Marshal(message)
	if err != nil {
		return err
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	_, err = t.stdin.Write(append(data, '\n'))
	return err
}

func (t *stdioTransport) request(ctx context.Context, method string, params any) (json.RawMessage, error) {
	t.mu.Lock()
	t.next++
	id := t.next
	ch := make(chan *rpcMessage, 1)
	t.pending[id] = ch
	t.mu.Unlock()
	rawID, _ := json.Marshal(id)
	if err := t.send(&rpcMessage{JSONRPC: "2.0", ID: rawID, Method: method, Params: params}); err != nil {
		return nil, err
	}
	select {
	case message := <-ch:
		if message.Error != nil {
			return nil, &rpcError{code: message.Error.Code, message: message.Error.Message}
		}
		return message.Result, nil
	case <-t.done:
		return nil, &rpcError{code: -32000, message: "Connection closed"}
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (t *stdioTransport) notify(ctx context.Context, method string, params any) error {
	return t.send(&rpcMessage{JSONRPC: "2.0", Method: method, Params: params})
}

func (t *stdioTransport) closedEarly() bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.exited
}

// close 按 SDK 的顺序收子进程：关 stdin → SIGTERM → SIGKILL，总预算 6 秒。
func (t *stdioTransport) close() {
	_ = t.stdin.Close()
	select {
	case <-t.done:
		return
	case <-time.After(2 * time.Second):
	}
	if t.command.Process != nil {
		_ = t.command.Process.Signal(syscall.SIGTERM)
	}
	select {
	case <-t.done:
		return
	case <-time.After(2 * time.Second):
	}
	if t.command.Process != nil {
		_ = t.command.Process.Kill()
	}
	select {
	case <-t.done:
	case <-time.After(closeTimeout - 4*time.Second):
	}
}

type rpcError struct {
	code    int
	message string
}

func (e *rpcError) Error() string { return e.message }

type httpTransport struct {
	url       string
	headers   map[string]string
	client    *http.Client
	mu        sync.Mutex
	sessionID string
	next      int64
}

func newHTTPTransport(server engine.MCPServer) *httpTransport {
	return &httpTransport{url: server.URL, headers: server.Headers, client: &http.Client{}}
}

func (t *httpTransport) post(ctx context.Context, message *rpcMessage) (*http.Response, error) {
	data, err := json.Marshal(message)
	if err != nil {
		return nil, err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, t.url, bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	for name, value := range t.headers {
		request.Header.Set(name, value)
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Accept", "application/json, text/event-stream")
	request.Header.Set("MCP-Protocol-Version", protocolVersion)
	t.mu.Lock()
	if t.sessionID != "" {
		request.Header.Set("Mcp-Session-Id", t.sessionID)
	}
	t.mu.Unlock()
	response, err := t.client.Do(request)
	if err != nil {
		return nil, err
	}
	if session := response.Header.Get("Mcp-Session-Id"); session != "" {
		t.mu.Lock()
		t.sessionID = session
		t.mu.Unlock()
	}
	return response, nil
}

func (t *httpTransport) request(ctx context.Context, method string, params any) (json.RawMessage, error) {
	t.mu.Lock()
	t.next++
	id := t.next
	t.mu.Unlock()
	rawID, _ := json.Marshal(id)
	response, err := t.post(ctx, &rpcMessage{JSONRPC: "2.0", ID: rawID, Method: method, Params: params})
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 64*1024))
		return nil, &httpStatusError{status: response.StatusCode, message: fmt.Sprintf("Error POSTing to endpoint (HTTP %d)", response.StatusCode)}
	}
	contentType := response.Header.Get("Content-Type")
	body, err := io.ReadAll(io.LimitReader(response.Body, 16*1024*1024))
	if err != nil {
		return nil, err
	}
	var messages []rpcMessage
	switch {
	case strings.HasPrefix(contentType, "text/event-stream"):
		for _, event := range strings.Split(strings.ReplaceAll(string(body), "\r\n", "\n"), "\n\n") {
			var data []string
			for _, line := range strings.Split(event, "\n") {
				if strings.HasPrefix(line, "data:") {
					data = append(data, strings.TrimPrefix(strings.TrimPrefix(line, "data:"), " "))
				}
			}
			if len(data) == 0 {
				continue
			}
			var message rpcMessage
			if err := json.Unmarshal([]byte(strings.Join(data, "\n")), &message); err != nil {
				return nil, &protocolError{message: "unknown message type"}
			}
			messages = append(messages, message)
		}
	case strings.HasPrefix(contentType, "application/json"):
		trimmed := bytes.TrimSpace(body)
		if bytes.HasPrefix(trimmed, []byte("[")) {
			if err := json.Unmarshal(trimmed, &messages); err != nil {
				return nil, &protocolError{message: "unknown message type"}
			}
		} else {
			var message rpcMessage
			if err := json.Unmarshal(trimmed, &message); err != nil {
				return nil, &protocolError{message: "unknown message type"}
			}
			messages = append(messages, message)
		}
	default:
		return nil, &httpStatusError{status: -1, message: fmt.Sprintf("Unexpected content type: %s", contentType)}
	}
	for _, message := range messages {
		if string(message.ID) != string(rawID) {
			continue
		}
		if message.Error != nil {
			return nil, &rpcError{code: message.Error.Code, message: message.Error.Message}
		}
		return message.Result, nil
	}
	return nil, &protocolError{message: "no response for request " + string(rawID)}
}

func (t *httpTransport) notify(ctx context.Context, method string, params any) error {
	response, err := t.post(ctx, &rpcMessage{JSONRPC: "2.0", Method: method, Params: params})
	if err != nil {
		return err
	}
	defer response.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 64*1024))
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return &httpStatusError{status: response.StatusCode, message: fmt.Sprintf("Error POSTing to endpoint (HTTP %d)", response.StatusCode)}
	}
	return nil
}

func (t *httpTransport) closedEarly() bool { return false }

func (t *httpTransport) close() {
	t.mu.Lock()
	session := t.sessionID
	t.mu.Unlock()
	if session == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, http.MethodDelete, t.url, nil)
	if err != nil {
		return
	}
	for name, value := range t.headers {
		request.Header.Set(name, value)
	}
	request.Header.Set("Mcp-Session-Id", session)
	if response, err := t.client.Do(request); err == nil {
		_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 64*1024))
		response.Body.Close()
	}
}

// ---------- 归类 ----------

type classified struct {
	code    string
	message string
}

var connectionFailure = regexp.MustCompile(`ECONNREFUSED|ENOTFOUND|ECONNRESET|EHOSTUNREACH|connection refused|no such host|connection reset|host is unreachable|network is unreachable`)
var protocolFailure = regexp.MustCompile(`(?i)protocol version|invalid initialize result|unknown message type`)

func classify(err error, transportKind string, closedEarly bool) classified {
	message := err.Error()
	var timeout *probeTimeoutError
	if errors.As(err, &timeout) {
		return classified{"timeout", message}
	}
	var status *httpStatusError
	if errors.As(err, &status) {
		described := message
		if status.status > 0 {
			described = fmt.Sprintf("HTTP %d: %s", status.status, message)
		}
		switch {
		case status.status == 401 || status.status == 403:
			return classified{"unauthorized", described}
		case status.status == -1:
			return classified{"protocol_error", described}
		case status.status >= 400:
			return classified{"http_error", described}
		}
		return classified{"unknown", described}
	}
	var rpc *rpcError
	if errors.As(err, &rpc) {
		if rpc.code == -32001 {
			return classified{"timeout", message}
		}
		// -32000 也是服务器自定义错误常用的码；只有 stdio 的传输先断了才算进程退出
		if transportKind == "stdio" && (closedEarly || (rpc.code == -32000 && strings.Contains(strings.ToLower(message), "connection closed"))) {
			return classified{"process_exited", message}
		}
		return classified{"unknown", message}
	}
	if transportKind == "stdio" && closedEarly {
		return classified{"process_exited", message}
	}
	var execErr *exec.Error
	if errors.As(err, &execErr) && errors.Is(execErr.Err, exec.ErrNotFound) || errors.Is(err, os.ErrNotExist) {
		return classified{"command_not_found", message}
	}
	var protocol *protocolError
	if errors.As(err, &protocol) || protocolFailure.MatchString(message) {
		return classified{"protocol_error", message}
	}
	var netErr net.Error
	if errors.As(err, &netErr) && netErr.Timeout() {
		return classified{"timeout", message}
	}
	var opErr *net.OpError
	if errors.As(err, &opErr) || connectionFailure.MatchString(message) {
		return classified{"connection_refused", message}
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return classified{"timeout", message}
	}
	return classified{"unknown", message}
}

// ProbeMcpServer 按配置连一次并列出工具。只有配置本身不合法才返回错误；连不上是正常的测试结果，放在返回值里。
// 结束时无论成败都关闭传输，stdio 的子进程由这里结束（stdin 关闭 → SIGTERM → SIGKILL）。
func ProbeMcpServer(ctx context.Context, server engine.MCPServer, opts ProbeOptions) (map[string]any, error) {
	if err := ValidateProbeTarget(server); err != nil {
		return nil, err
	}
	timeout := opts.Timeout
	if timeout <= 0 {
		timeout = probeTimeout
	}
	secrets := SecretValues(server)
	started := time.Now()
	bounded, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	info := opts.ClientInfo
	if info == nil {
		info = &ClientInfo{Name: "monkeyai", Version: "0.1.0"}
	}
	finish := func(result map[string]any, stderr string) map[string]any {
		if stderr != "" {
			result["stderr"] = RedactSecrets(stderr, secrets)
		}
		result["durationMs"] = time.Since(started).Milliseconds()
		return result
	}
	failure := func(err error, kind string, closedEarly bool, stderr string) map[string]any {
		if bounded.Err() != nil {
			if ctx.Err() == nil {
				err = &probeTimeoutError{ms: timeout.Milliseconds()}
			} else {
				err = errors.New("cancelled")
			}
		}
		result := classify(err, kind, closedEarly)
		return finish(map[string]any{"ok": false, "code": result.code, "error": RedactSecrets(result.message, secrets), "tools": []map[string]any{}}, stderr)
	}
	var conn transport
	var stderrOf func() string = func() string { return "" }
	if server.Transport == "stdio" {
		stdio, err := newStdioTransport(bounded, server, opts)
		if err != nil {
			return failure(err, server.Transport, false, ""), nil
		}
		stderrOf = stdio.stderr.String
		conn = stdio
	} else {
		conn = newHTTPTransport(server)
	}
	defer conn.close()
	raw, err := conn.request(bounded, "initialize", map[string]any{"protocolVersion": protocolVersion, "capabilities": map[string]any{}, "clientInfo": info})
	if err != nil {
		return failure(err, server.Transport, conn.closedEarly(), stderrOf()), nil
	}
	var initialized struct {
		ProtocolVersion string `json:"protocolVersion"`
		ServerInfo      *struct {
			Name    string `json:"name"`
			Version string `json:"version"`
		} `json:"serverInfo"`
	}
	if err := json.Unmarshal(raw, &initialized); err != nil || initialized.ProtocolVersion == "" {
		return failure(&protocolError{message: "invalid initialize result"}, server.Transport, conn.closedEarly(), stderrOf()), nil
	}
	if err := conn.notify(bounded, "notifications/initialized", map[string]any{}); err != nil {
		return failure(err, server.Transport, conn.closedEarly(), stderrOf()), nil
	}
	tools := []map[string]any{}
	cursor := ""
	for {
		params := map[string]any{}
		if cursor != "" {
			params["cursor"] = cursor
		}
		raw, err := conn.request(bounded, "tools/list", params)
		if err != nil {
			return failure(err, server.Transport, conn.closedEarly(), stderrOf()), nil
		}
		var page struct {
			Tools []struct {
				Name        string `json:"name"`
				Description string `json:"description"`
			} `json:"tools"`
			NextCursor string `json:"nextCursor"`
		}
		if err := json.Unmarshal(raw, &page); err != nil {
			return failure(&protocolError{message: "unknown message type"}, server.Transport, conn.closedEarly(), stderrOf()), nil
		}
		for _, tool := range page.Tools {
			if len(tools) >= maxTools {
				break
			}
			item := map[string]any{"name": tool.Name}
			if tool.Description != "" {
				item["description"] = text.TruncateCodePoints(tool.Description, maxDescriptionChars)
			}
			tools = append(tools, item)
		}
		cursor = page.NextCursor
		if len(tools) >= maxTools || cursor == "" {
			break
		}
	}
	result := map[string]any{"ok": true, "tools": tools}
	if initialized.ServerInfo != nil {
		result["server"] = map[string]any{"name": initialized.ServerInfo.Name, "version": initialized.ServerInfo.Version}
	}
	return finish(result, stderrOf()), nil
}
