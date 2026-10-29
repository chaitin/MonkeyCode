/**
 * [INPUT]: 依赖 MCP 配置、子进程管道、serverhttp 独立 TLS 客户端与平台进程函数。
 * [OUTPUT]: 提供 MCP 连接探测、工具发现与凭据脱敏。
 * [POS]: 运行时的独立探测入口；不依赖引擎会话。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package discovery

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/serverhttp"
	"github.com/chaitin/MonkeyAI/runtime/internal/text"
)

// 本机 MCP 的连接测试：不经引擎，运行时自己按同一份配置做一次 initialize → tools/list 握手。
// 引擎没有脱离会话的探测方法，而开会话又要模型和上下文；这里只回答"这条配置能不能连上、有哪些工具"。
// 与引擎保持一致的地方：stdio 继承完整进程环境并叠加配置的 env、用登录 shell 的 PATH 找命令、每台服务器 30 秒上限、
// 错误文本里抹掉配置里的凭据值。握手的细节（提出的协议版本、对初始化结果的检查、HTTP 头、stdio 的关闭顺序）
// 照原 TS 内核（已删除）所用的 TS SDK（@modelcontextprotocol/sdk 1.30）。
// 进程相关的平台差异在 probe_unix.go / probe_windows.go。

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
	probeTimeout        = 30 * time.Second
	stderrTailChars     = 4000
	maxTools            = 1000
	maxDescriptionChars = 1000
	redacted            = "[REDACTED]"
	// 太短的值不当凭据：把 "k" 从错误文本里抹掉只会把 "key" 变成乱码，真正的令牌不会只有两三个字符
	minSecretChars = 4
	// latestProtocolVersion 是握手时提出的版本，同 SDK 的 LATEST_PROTOCOL_VERSION
	latestProtocolVersion = "2025-11-25"
	loginShellLimit       = 5 * time.Second
	// 登录 shell 退出后管道最多再等这么久：profile 留在后台的进程可能一直占着 stdout
	loginShellWaitDelay = time.Second
	// 同 execFile 的 maxBuffer：输出超过它就当没拿到
	loginShellMaxOutput = 1024 * 1024
	pathMarker          = "__MONKEYAI_PATH__"
	// stdio 一条消息（一行）的上限，同 SDK 的 STDIO_DEFAULT_MAX_BUFFER_SIZE；超了就关掉传输
	maxStdioMessageBytes = 10 * 1024 * 1024
	// HTTP 应答里一条消息（JSON 正文或一个 SSE 事件）的上限
	maxHTTPMessageBytes = 16 * 1024 * 1024
	// 非 2xx 应答的正文进错误说明：最多读这么多字节，抹掉凭据后最多留这么多码点
	maxErrorBodyBytes = 64 * 1024
	maxErrorBodyChars = 1000
)

// supportedProtocolVersions 同 SDK 的 SUPPORTED_PROTOCOL_VERSIONS：服务器选了别的版本就断开。
var supportedProtocolVersions = []string{latestProtocolVersion, "2025-06-18", "2025-03-26", "2024-11-05", "2024-10-07"}

// 关闭 stdio 的节奏；测试会调短。
var (
	// closeStep 是关闭 stdio 的每一步等待：关 stdin、SIGTERM 之后各等这么久（同 SDK），SIGKILL 之后再等一步，
	// 合起来就是 TS 关闭传输的 6 秒预算（CLOSE_TIMEOUT_MS）
	closeStep = 2 * time.Second
	// stdioWaitDelay：子进程退出、stdout 读完后，stderr 最多再等这么久才算连接关闭（孙进程可能单独占着它）
	stdioWaitDelay = 2 * time.Second
)

type probeTimeoutError struct{ ms int64 }

func (e *probeTimeoutError) Error() string { return fmt.Sprintf("no response within %dms", e.ms) }

// httpStatusError 同 SDK 的 StreamableHTTPError：status 是 HTTP 状态码，-1 表示应答的内容类型不对。
type httpStatusError struct {
	status  int
	message string
}

func (e *httpStatusError) Error() string { return e.message }

type protocolError struct{ message string }

func (e *protocolError) Error() string { return e.message }

// fetchError 同 fetch 的 "fetch failed"：请求没发出去或没拿到应答头（DNS、拒绝连接、TLS 握手……）。
// 只留内层错误：*url.Error 的文本带着完整地址，查询参数里可能就是凭据。
type fetchError struct{ err error }

func (e *fetchError) Error() string { return e.err.Error() }

func (e *fetchError) Unwrap() error { return e.err }

// rpcError 同 SDK 的 McpError：服务器回的 JSON-RPC 错误，或传输断开（-32000 Connection closed）。
type rpcError struct {
	code    int
	message string
}

func (e *rpcError) Error() string { return fmt.Sprintf("MCP error %d: %s", e.code, e.message) }

func connectionClosed() error { return &rpcError{code: -32000, message: "Connection closed"} }

// withoutURL 剥掉 *url.Error：它的文本是 `Post "<完整地址>": <原因>`，只留原因。
func withoutURL(err error) error {
	var urlErr *url.Error
	for errors.As(err, &urlErr) && urlErr.Err != nil {
		err = urlErr.Err
	}
	return err
}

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

// SecretValues 是配置里所有可能是凭据的值：env 与 header 的值、Bearer 后面的令牌、URL 查询参数的值
// （解码后的值和地址里原样的编码形式都算，`?token=abcd%2Bef12` 两种写法都可能出现在错误文本里）；
// 长的先抹，免得短的先把长的切碎。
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
			for _, pair := range strings.Split(parsed.RawQuery, "&") {
				_, raw, _ := strings.Cut(pair, "=")
				add(raw)
				if decoded, err := url.QueryUnescape(raw); err == nil {
					add(decoded)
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

// envName 是 "名=值" 里的名。Windows 有以 '=' 开头的隐藏变量（"=C:=C:\work"），从第二个字符起找 '='。
func envName(entry string) string {
	start := 0
	if strings.HasPrefix(entry, "=") {
		start = 1
	}
	if index := strings.IndexByte(entry[start:], '='); index >= 0 {
		return entry[:start+index]
	}
	return entry
}

// sameEnvName：Windows 上环境变量名不分大小写（PATH 在那里通常写作 Path），其他平台区分。
func sameEnvName(a, b string) bool {
	if envNamesFoldCase {
		return strings.EqualFold(a, b)
	}
	return a == b
}

// stripRuntimeSecrets：运行时自己的凭据不能进入任何子进程及它们再拉起的工具（不变量 5）。
func stripRuntimeSecrets(env []string) []string {
	out := make([]string, 0, len(env))
	for _, entry := range env {
		name := envName(entry)
		if !slices.ContainsFunc(engine.RuntimeSecretEnv, func(secret string) bool { return sameEnvName(name, secret) }) {
			out = append(out, entry)
		}
	}
	return out
}

// lookupEnv 取变量的值；同名出现多次时取最后一个，与 exec 给子进程去重的结果一致。
func lookupEnv(env []string, name string) string {
	value := ""
	for _, entry := range env {
		if key := envName(entry); len(key) < len(entry) && sameEnvName(key, name) {
			value = entry[len(key)+1:]
		}
	}
	return value
}

// withEnv 设置一个变量：去掉所有同名项（Windows 上不分大小写），再接在末尾。
func withEnv(env []string, name, value string) []string {
	out := make([]string, 0, len(env)+1)
	for _, entry := range env {
		if !sameEnvName(envName(entry), name) {
			out = append(out, entry)
		}
	}
	return append(out, name+"="+value)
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

var loginPathPattern = regexp.MustCompile(regexp.QuoteMeta(pathMarker) + `([\s\S]*?)` + regexp.QuoteMeta(pathMarker))

// loginShellPath：图形界面拉起的进程继承的是系统默认 PATH，rc 文件里的 nvm / pyenv / homebrew 目录都不在。
// 引擎会用登录 shell 的 PATH 补齐再去找 MCP 命令；探测走同一条规则。只跑 -l 不跑 -i：profile 里有 PATH，
// rc 的交互式初始化不需要，也避免触发 macOS 的目录访问授权弹窗。Windows 的图形进程本来就有完整用户环境，不处理。
// 结果只取一次：这段在 sync.Once 里，它多久，并发的 stdio 探测就等多久，所以必须有界（见 captureLoginShellPath）。
func loginShellPath() string {
	loginPath.once.Do(func() {
		if runtime.GOOS == "windows" {
			return
		}
		loginPath.value = captureLoginShellPath(os.Getenv("SHELL"), loginShellLimit)
	})
	return loginPath.value
}

// captureLoginShellPath 跑一次登录 shell 打印 PATH，拿不到就是空串。
// 到 limit 连同它拉起的进程一起结束（execFile 到点会结束 shell 并断开它的标准流）；shell 退出后，
// profile 留在后台的进程可能还占着 stdout，管道最多再等 loginShellWaitDelay。
func captureLoginShellPath(shell string, limit time.Duration) string {
	if shell == "" {
		return ""
	}
	ctx, cancel := context.WithTimeout(context.Background(), limit)
	defer cancel()
	command := exec.CommandContext(ctx, shell, "-l", "-c", `printf '\n`+pathMarker+`%s`+pathMarker+`' "$PATH"`)
	// 登录 shell 也是子进程：profile 里跑的工具同样拿不到运行时的凭据
	command.Env = stripRuntimeSecrets(os.Environ())
	configureProcess(command)
	command.Cancel = func() error { return killProcess(command) }
	command.WaitDelay = loginShellWaitDelay
	output := &cappedBuffer{limit: loginShellMaxOutput}
	command.Stdout = output
	if err := command.Run(); err != nil {
		// shell 已经正常退出、只是后台进程还占着管道：它打印的内容已经全部收到
		if !errors.Is(err, exec.ErrWaitDelay) || command.ProcessState == nil || !command.ProcessState.Success() {
			return ""
		}
	}
	if output.overflow {
		return ""
	}
	// rc 文件可能往 stdout 打杂音，只认标记之间的那一段
	match := loginPathPattern.FindSubmatch(output.buf.Bytes())
	if match == nil {
		return ""
	}
	return strings.TrimSpace(string(match[1]))
}

// cappedBuffer 只留前 limit 字节，超出的照收不误（不让对方写阻塞），只记一笔。
// 不嵌入 bytes.Buffer：否则 io.Copy 会走它的 ReadFrom，绕过这里的上限。
type cappedBuffer struct {
	buf      bytes.Buffer
	limit    int
	overflow bool
}

func (b *cappedBuffer) Write(p []byte) (int, error) {
	if room := b.limit - b.buf.Len(); len(p) > room {
		b.overflow = true
		if room > 0 {
			b.buf.Write(p[:room])
		}
		return len(p), nil
	}
	return b.buf.Write(p)
}

// repairedPath 是子进程的 PATH：当前值在前，登录 shell 里多出来的目录接在后面。
func repairedPath(current string) string {
	if login := loginShellPath(); login != "" {
		return unionPath(current, login)
	}
	return current
}

// lookCommand 照 exec.LookPath 的规则找命令，只是查的是子进程环境里的 PATH（Windows 还有 PATHEXT），不是运行时自己的：
// 图形界面拉起的运行时 PATH 不全，引擎按补齐后的 PATH 能跑的 npx/uvx/docker，这里也得找得到。
func lookCommand(file string, env []string) (string, error) {
	return lookCommandIn(file, lookupEnv(env, "PATH"), executableExts(lookupEnv(env, "PATHEXT")))
}

// lookCommandIn：带目录的命令直接检查，否则在 path 的各个目录里找；exts 非空（Windows）时按它补扩展名。
// 与 exec.LookPath 一样不从当前目录隐式找：PATH 里的空项跳过，在相对目录里找到的报 exec.ErrDot。
func lookCommandIn(file, path string, exts []string) (string, error) {
	if hasPathSeparator(file) {
		found, err := findExecutable(file, exts)
		if err != nil {
			return "", &exec.Error{Name: file, Err: err}
		}
		return found, nil
	}
	for _, dir := range filepath.SplitList(path) {
		if dir == "" {
			continue
		}
		found, err := findExecutable(filepath.Join(dir, file), exts)
		if err != nil {
			continue
		}
		if !filepath.IsAbs(found) {
			return "", &exec.Error{Name: file, Err: exec.ErrDot}
		}
		return found, nil
	}
	return "", &exec.Error{Name: file, Err: exec.ErrNotFound}
}

// findExecutable：exts 为空时只看这一个文件；否则名字自带扩展名先试原名，再逐个补上 exts 里的扩展名。
func findExecutable(file string, exts []string) (string, error) {
	if len(exts) == 0 {
		return file, checkExecutable(file)
	}
	if hasExt(file) && checkExecutable(file) == nil {
		return file, nil
	}
	for _, ext := range exts {
		if candidate := file + ext; checkExecutable(candidate) == nil {
			return candidate, nil
		}
	}
	return "", fs.ErrNotExist
}

// hasExt 同 exec 在 Windows 上的判断：最后一个路径分隔符之后还有 '.'。
func hasExt(file string) bool {
	index := strings.LastIndex(file, ".")
	return index >= 0 && strings.LastIndexAny(file, `:\/`) < index
}

// ---------- 最小 MCP 客户端 ----------

type rpcMessage struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method,omitempty"`
	Params  any             `json:"params,omitempty"`
	Result  json.RawMessage `json:"result,omitempty"`
	Error   *rpcErrorBody   `json:"error,omitempty"`
}

type rpcErrorBody struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

// responseID 是这条应答对应的请求 id；服务器发来的请求和通知带 method，不算应答。
// SDK 用 Number(id) 对号，数字写成字符串也认。
func (m *rpcMessage) responseID() (int64, bool) {
	raw := bytes.TrimSpace(m.ID)
	if m.Method != "" || len(raw) == 0 || bytes.Equal(raw, []byte("null")) {
		return 0, false
	}
	var number int64
	if json.Unmarshal(raw, &number) == nil {
		return number, true
	}
	var quoted string
	if json.Unmarshal(raw, &quoted) == nil {
		if number, err := strconv.ParseInt(strings.TrimSpace(quoted), 10, 64); err == nil {
			return number, true
		}
	}
	return 0, false
}

func (m *rpcMessage) answers(id int64) bool {
	got, ok := m.responseID()
	return ok && got == id
}

func (m *rpcMessage) outcome() (json.RawMessage, error) {
	if m.Error != nil {
		return nil, &rpcError{code: m.Error.Code, message: m.Error.Message}
	}
	return m.Result, nil
}

// transport 是能发请求、收应答的一条连接。
type transport interface {
	// request 发一个请求并等它的应答结果
	request(ctx context.Context, method string, params any) (json.RawMessage, error)
	// notify 发一条通知
	notify(ctx context.Context, method string, params any) error
	// setProtocolVersion 记下握手协商出的版本；HTTP 此后的每个请求都带上它
	setProtocolVersion(version string)
	close()
	// closedEarly：握手没完连接就断了（stdio 子进程退出）
	closedEarly() bool
}

// stdioTransport 是一个子进程：stdin 写请求、stdout 一行一条读应答、stderr 留最后一段。
// 三根管道都是自己建的（不用 StdinPipe/StdoutPipe，也不让 exec 替我们读 stderr）：exec 会在子进程一退出就关掉它管的管道，
// 管道里没读完的应答会丢，还在服务的孙进程（包装进程退出后接手的服务器）也会被切断。于是 cmd.Wait 只等子进程本身，
// 回收与管道是否读完互不牵连——孙进程占着管道时子进程照样回收，不留僵尸；管道由 close 收尾。
type stdioTransport struct {
	command *exec.Cmd
	stdin   *os.File
	stdout  *os.File
	stderr  *os.File
	tail    *tailBuffer

	writeMu sync.Mutex
	mu      sync.Mutex
	pending map[int64]chan *rpcMessage
	next    int64
	exited  bool

	// reaped：cmd.Wait 已返回，子进程回收了
	reaped chan struct{}
	// drained：stdout 读到了头（持有写端的进程都退出了，或我们关掉了读端）
	drained chan struct{}
	// stderrDone：stderr 读到了头
	stderrDone chan struct{}
	// done：子进程已回收、stdout 已读完（stderr 也读完，或已等过 stdioWaitDelay）；SDK 在这时把没等到应答的请求判为 Connection closed
	done chan struct{}
	// quiet：子进程已回收，三路管道都没人了，即 Node 子进程的 'close'；close 据此决定要不要发信号
	quiet chan struct{}
}

type tailBuffer struct {
	mu    sync.Mutex
	value string
}

func (t *tailBuffer) Write(p []byte) (int, error) {
	t.mu.Lock()
	t.value = text.TailCodePoints(t.value+string(p), stderrTailChars)
	t.mu.Unlock()
	return len(p), nil
}

func (t *tailBuffer) String() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.value
}

func closeFiles(files ...*os.File) {
	for _, file := range files {
		_ = file.Close()
	}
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
	// 与 TS 相同的叠加顺序：进程环境（去掉运行时凭据）→ PATH → 配置的 env
	env := withEnv(base, "PATH", path)
	names := make([]string, 0, len(server.Env))
	for name := range server.Env {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		env = withEnv(env, name, server.Env[name])
	}
	resolved, err := lookCommand(server.Command, env)
	if err != nil {
		return nil, err
	}
	command := exec.Command(resolved, server.Args...)
	// argv[0] 仍是配置里写的命令，与按 PATH 找到它时一样
	command.Args[0] = server.Command
	command.Env = env
	configureProcess(command)
	// 三路标准流都是 *os.File，Wait 本就不等管道；万一以后改成由 exec 代读，这里管住它
	command.WaitDelay = stdioWaitDelay
	var pipes [6]*os.File // stdin 读/写、stdout 读/写、stderr 读/写
	for i := 0; i < len(pipes); i += 2 {
		if pipes[i], pipes[i+1], err = os.Pipe(); err != nil {
			closeFiles(pipes[:i]...)
			return nil, err
		}
	}
	command.Stdin, command.Stdout, command.Stderr = pipes[0], pipes[3], pipes[5]
	err = command.Start()
	// 子进程已有自己的一份；我们这份不关，对方永远等不到 EOF
	closeFiles(pipes[0], pipes[3], pipes[5])
	if err != nil {
		closeFiles(pipes[1], pipes[2], pipes[4])
		return nil, err
	}
	t := &stdioTransport{
		command:    command,
		stdin:      pipes[1],
		stdout:     pipes[2],
		stderr:     pipes[4],
		tail:       &tailBuffer{},
		pending:    map[int64]chan *rpcMessage{},
		reaped:     make(chan struct{}),
		drained:    make(chan struct{}),
		stderrDone: make(chan struct{}),
		done:       make(chan struct{}),
		quiet:      make(chan struct{}),
	}
	go t.read()
	go t.readStderr()
	go t.wait()
	return t, nil
}

func (t *stdioTransport) read() {
	defer close(t.drained)
	scanner := bufio.NewScanner(t.stdout)
	scanner.Buffer(make([]byte, 0, 64*1024), maxStdioMessageBytes)
	for scanner.Scan() {
		t.dispatch(scanner.Bytes())
	}
	if errors.Is(scanner.Err(), bufio.ErrTooLong) {
		// SDK 的读缓冲超限会关掉传输：结束子进程，没等到应答的请求随之得到 Connection closed
		_ = killProcess(t.command)
		_, _ = io.Copy(io.Discard, t.stdout)
	}
}

func (t *stdioTransport) readStderr() {
	defer close(t.stderrDone)
	_, _ = io.Copy(t.tail, t.stderr)
}

func (t *stdioTransport) dispatch(line []byte) {
	var message rpcMessage
	// 不是 JSON 的行（有的服务器往 stdout 打日志）跳过，与 SDK 一样
	if json.Unmarshal(line, &message) != nil {
		return
	}
	id, ok := message.responseID()
	if !ok {
		return
	}
	t.mu.Lock()
	ch := t.pending[id]
	delete(t.pending, id)
	t.mu.Unlock()
	if ch != nil {
		ch <- &message
	}
}

// wait 回收子进程，不等任何管道。连接算关闭要等 stdout 也读到头：子进程退出前写的应答还在管道里，先让 read 交出去；
// 孙进程还占着 stdout 就说明它还在，连接也就还在（Node 同样要等标准流都关了才发 'close'）。
// stderr 通常同时到头，好让失败结果带上完整的错误输出；孙进程单独占着它时最多再等 stdioWaitDelay，但不切断它。
func (t *stdioTransport) wait() {
	_ = t.command.Wait()
	close(t.reaped)
	<-t.drained
	waitClosed(t.stderrDone, stdioWaitDelay)
	t.mu.Lock()
	t.exited = true
	t.mu.Unlock()
	close(t.done)
	<-t.stderrDone
	close(t.quiet)
}

// send 写一条消息。子进程不读 stdin、管道写满时写入会一直挂着：不让它拖过 ctx，close 关掉写端时它才返回。
func (t *stdioTransport) send(ctx context.Context, message *rpcMessage) error {
	data, err := json.Marshal(message)
	if err != nil {
		return err
	}
	written := make(chan error, 1)
	go func() {
		t.writeMu.Lock()
		defer t.writeMu.Unlock()
		_, err := t.stdin.Write(append(data, '\n'))
		written <- err
	}()
	select {
	case err := <-written:
		return err
	case <-ctx.Done():
		return ctx.Err()
	}
}

// writeFailed：写不进 stdin 说明子进程那头已经关了（EPIPE）。SDK 的写入失败不会让请求失败，
// 请求一直挂到传输关闭（Connection closed → process_exited）或超时；照做，不报 "broken pipe"。
func (t *stdioTransport) writeFailed(ctx context.Context) error {
	select {
	case <-t.done:
		return connectionClosed()
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (t *stdioTransport) request(ctx context.Context, method string, params any) (json.RawMessage, error) {
	t.mu.Lock()
	t.next++
	id := t.next
	ch := make(chan *rpcMessage, 1)
	t.pending[id] = ch
	t.mu.Unlock()
	defer func() {
		t.mu.Lock()
		delete(t.pending, id)
		t.mu.Unlock()
	}()
	rawID, _ := json.Marshal(id)
	if err := t.send(ctx, &rpcMessage{JSONRPC: "2.0", ID: rawID, Method: method, Params: params}); err != nil {
		return nil, t.writeFailed(ctx)
	}
	return awaitResponse(ctx, ch, t.done)
}

// awaitResponse 等应答。应答和退出可能一起到，select 随机挑一个：done 要等 stdout 读完才关，
// 那时读到的应答已经在 ch 里了，所以看到 done 之后先不阻塞地再看一眼 ch，才报 Connection closed。
func awaitResponse(ctx context.Context, ch <-chan *rpcMessage, done <-chan struct{}) (json.RawMessage, error) {
	select {
	case message := <-ch:
		return message.outcome()
	case <-done:
		select {
		case message := <-ch:
			return message.outcome()
		default:
			return nil, connectionClosed()
		}
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (t *stdioTransport) notify(ctx context.Context, method string, params any) error {
	if err := t.send(ctx, &rpcMessage{JSONRPC: "2.0", Method: method, Params: params}); err != nil {
		return t.writeFailed(ctx)
	}
	return nil
}

func (t *stdioTransport) setProtocolVersion(string) {}

func (t *stdioTransport) closedEarly() bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.exited
}

// close 按 SDK 的顺序收子进程：关 stdin 等它自己退出，不退出就 SIGTERM，再不退出就 SIGKILL，每步等 closeStep。
// "退出"指 quiet：子进程已回收，管道也都没人了。信号发给整个进程组（Windows 只能结束子进程本身）：
// npx/uvx/sh 这类包装拉起的真正服务器是孙进程，只结束子进程的话它会一直占着管道。
// 子进程回收之后，只有还有人占着管道（多半是组里的孙进程，组号因此还没被复用）才会发信号。
func (t *stdioTransport) close() {
	_ = t.stdin.Close()
	if !waitClosed(t.quiet, closeStep) {
		_ = terminateProcess(t.command)
		if !waitClosed(t.quiet, closeStep) {
			_ = killProcess(t.command)
			waitClosed(t.quiet, closeStep)
		}
	}
	// 进程组外的进程（自己 setsid 了）仍可能占着管道：不再读了，读协程随之结束
	closeFiles(t.stdout, t.stderr)
}

func waitClosed(ch <-chan struct{}, limit time.Duration) bool {
	if limit <= 0 {
		select {
		case <-ch:
			return true
		default:
			return false
		}
	}
	timer := time.NewTimer(limit)
	defer timer.Stop()
	select {
	case <-ch:
		return true
	case <-timer.C:
		return false
	}
}

// httpTransport 是 Streamable HTTP：每条消息一个 POST，应答是 JSON 或 SSE 流。
type httpTransport struct {
	url     string
	headers map[string]string
	// secrets 用来在截断错误应答的正文之前先抹掉凭据，免得截断处留下半截令牌
	secrets []string
	client  *http.Client

	mu              sync.Mutex
	sessionID       string
	protocolVersion string
	next            int64
}

func newHTTPTransport(server engine.MCPServer, secrets []string) (*httpTransport, error) {
	client, err := serverhttp.NewClient(server.TLSInsecureSkipVerify)
	if err != nil {
		return nil, err
	}
	return &httpTransport{url: server.URL, headers: server.Headers, secrets: secrets, client: client}, nil
}

func (t *httpTransport) setProtocolVersion(version string) {
	t.mu.Lock()
	t.protocolVersion = version
	t.mu.Unlock()
}

// prepare 按 SDK 的顺序放请求头：会话与协商出的版本在前，配置的 header 可以盖过它们。
// MCP-Protocol-Version 只在握手成功之后才有，initialize 本身不带。
func (t *httpTransport) prepare(request *http.Request) {
	t.mu.Lock()
	session, version := t.sessionID, t.protocolVersion
	t.mu.Unlock()
	if session != "" {
		request.Header.Set("Mcp-Session-Id", session)
	}
	if version != "" {
		request.Header.Set("Mcp-Protocol-Version", version)
	}
	for name, value := range t.headers {
		request.Header.Set(name, value)
	}
}

// excerpt 是错误应答正文在错误说明里的样子：先抹凭据再截断。
func (t *httpTransport) excerpt(body []byte) string {
	out := RedactSecrets(strings.ToValidUTF8(string(body), "\uFFFD"), t.secrets)
	if text.CodePointLength(out) > maxErrorBodyChars {
		out = text.TruncateCodePoints(out, maxErrorBodyChars) + "…"
	}
	return out
}

func (t *httpTransport) post(ctx context.Context, message *rpcMessage) (*http.Response, error) {
	data, err := json.Marshal(message)
	if err != nil {
		return nil, err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, t.url, bytes.NewReader(data))
	if err != nil {
		return nil, &fetchError{err: withoutURL(err)}
	}
	t.prepare(request)
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Accept", "application/json, text/event-stream")
	response, err := t.client.Do(request)
	if err != nil {
		return nil, &fetchError{err: withoutURL(err)}
	}
	if session := response.Header.Get("Mcp-Session-Id"); session != "" {
		t.mu.Lock()
		t.sessionID = session
		t.mu.Unlock()
	}
	if response.StatusCode < 200 || response.StatusCode > 299 {
		body, _ := io.ReadAll(io.LimitReader(response.Body, maxErrorBodyBytes))
		_ = response.Body.Close()
		return nil, &httpStatusError{status: response.StatusCode, message: "Streamable HTTP error: Error POSTing to endpoint: " + t.excerpt(body)}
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
	// 拿到应答就关，不等流结束：服务器可以让 SSE 流一直开着
	defer response.Body.Close()
	if response.StatusCode == http.StatusAccepted {
		return nil, &protocolError{message: fmt.Sprintf("Streamable HTTP error: request %d was accepted (HTTP 202) without a response", id)}
	}
	contentType := response.Header.Get("Content-Type")
	var message *rpcMessage
	switch mediaType(contentType) {
	case "text/event-stream":
		message, err = readEventStream(response.Body, id)
	case "application/json":
		message, err = readJSONResponse(response.Body, id)
	default:
		return nil, &httpStatusError{status: -1, message: "Streamable HTTP error: Unexpected content type: " + contentType}
	}
	if err != nil {
		return nil, err
	}
	return message.outcome()
}

// mediaType 是 Content-Type 的 type/subtype（小写、不含参数），同 SDK 的 mediaTypeEssence；参数段写坏了也认前面的类型。
func mediaType(header string) string {
	media, _, err := mime.ParseMediaType(header)
	if err != nil && !errors.Is(err, mime.ErrInvalidMediaParameter) {
		return ""
	}
	return media
}

func readJSONResponse(body io.Reader, id int64) (*rpcMessage, error) {
	data, err := io.ReadAll(io.LimitReader(body, maxHTTPMessageBytes))
	if err != nil {
		return nil, err
	}
	data = bytes.TrimSpace(data)
	var messages []rpcMessage
	if bytes.HasPrefix(data, []byte("[")) {
		err = json.Unmarshal(data, &messages)
	} else {
		var message rpcMessage
		err = json.Unmarshal(data, &message)
		messages = append(messages, message)
	}
	if err != nil {
		return nil, &protocolError{message: "Streamable HTTP error: invalid JSON-RPC response: " + err.Error()}
	}
	for i := range messages {
		if messages[i].answers(id) {
			return &messages[i], nil
		}
	}
	return nil, &protocolError{message: fmt.Sprintf("Streamable HTTP error: no response to request %d", id)}
}

// readEventStream 逐行读 SSE，等到 id 对上的应答立刻返回。与 SDK 一样跳过没有 data 的事件（预备事件、保活）、
// 不是 message 类型的事件、解析不了的 data，以及服务器发来的请求和通知；流到头还没有应答是协议错误。
func readEventStream(body io.Reader, id int64) (*rpcMessage, error) {
	scanner := bufio.NewScanner(body)
	scanner.Buffer(make([]byte, 0, 64*1024), maxHTTPMessageBytes)
	scanner.Split(scanEventLines)
	var data []string
	size := 0
	event := ""
	first := true
	for scanner.Scan() {
		line := scanner.Text()
		if first {
			line = strings.TrimPrefix(line, "\uFEFF")
			first = false
		}
		if line == "" {
			if len(data) > 0 && (event == "" || event == "message") {
				var message rpcMessage
				if json.Unmarshal([]byte(strings.Join(data, "\n")), &message) == nil && message.answers(id) {
					return &message, nil
				}
			}
			data, size, event = nil, 0, ""
			continue
		}
		if strings.HasPrefix(line, ":") {
			continue
		}
		field, value, _ := strings.Cut(line, ":")
		value = strings.TrimPrefix(value, " ")
		switch field {
		case "data":
			if size += len(value) + 1; size > maxHTTPMessageBytes {
				return nil, &protocolError{message: fmt.Sprintf("Streamable HTTP error: SSE event exceeds %d bytes", maxHTTPMessageBytes)}
			}
			data = append(data, value)
		case "event":
			event = value
		}
	}
	if err := scanner.Err(); err != nil {
		if errors.Is(err, bufio.ErrTooLong) {
			return nil, &protocolError{message: fmt.Sprintf("Streamable HTTP error: SSE line exceeds %d bytes", maxHTTPMessageBytes)}
		}
		return nil, err
	}
	return nil, &protocolError{message: fmt.Sprintf("Streamable HTTP error: SSE stream ended without a response to request %d", id)}
}

// scanEventLines 按 SSE 的规则切行：CRLF、LF、单独的 CR 都算行尾；数据末尾的 CR 要等下一个字节才知道是不是 CRLF。
func scanEventLines(data []byte, atEOF bool) (int, []byte, error) {
	for i, b := range data {
		switch b {
		case '\n':
			return i + 1, data[:i], nil
		case '\r':
			if i+1 < len(data) {
				if data[i+1] == '\n' {
					return i + 2, data[:i], nil
				}
				return i + 1, data[:i], nil
			}
			if atEOF {
				return i + 1, data[:i], nil
			}
			return 0, nil, nil
		}
	}
	if atEOF && len(data) > 0 {
		return len(data), data, nil
	}
	return 0, nil, nil
}

func (t *httpTransport) notify(ctx context.Context, method string, params any) error {
	response, err := t.post(ctx, &rpcMessage{JSONRPC: "2.0", Method: method, Params: params})
	if err != nil {
		return err
	}
	// 通知没有应答可等，正文是什么都不读（SDK 同样直接取消）
	_ = response.Body.Close()
	return nil
}

func (t *httpTransport) closedEarly() bool { return false }

func (t *httpTransport) close() {
	if t.client.Transport != nil {
		defer t.client.CloseIdleConnections()
	}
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
	t.prepare(request)
	if response, err := t.client.Do(request); err == nil {
		_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 64*1024))
		_ = response.Body.Close()
	}
}

// ---------- 握手结果 ----------

type initializeResult struct {
	protocolVersion string
	serverName      string
	serverVersion   string
}

// parseInitializeResult 照 SDK 的 InitializeResultSchema 与版本检查：protocolVersion、capabilities、
// serverInfo（name 与 version）缺一不可，服务器选的版本必须在 SDK 支持的范围里。
func parseInitializeResult(raw json.RawMessage) (*initializeResult, error) {
	invalid := func(detail string) error { return &protocolError{message: "invalid initialize result: " + detail} }
	if !isJSONObject(raw) {
		return nil, invalid("expected an object")
	}
	var result struct {
		ProtocolVersion *string         `json:"protocolVersion"`
		Capabilities    json.RawMessage `json:"capabilities"`
		ServerInfo      json.RawMessage `json:"serverInfo"`
	}
	if err := json.Unmarshal(raw, &result); err != nil {
		return nil, invalid(err.Error())
	}
	if result.ProtocolVersion == nil {
		return nil, invalid("protocolVersion is required")
	}
	if !isJSONObject(result.Capabilities) {
		return nil, invalid("capabilities must be an object")
	}
	if !isJSONObject(result.ServerInfo) {
		return nil, invalid("serverInfo must be an object")
	}
	var server struct {
		Name    *string `json:"name"`
		Version *string `json:"version"`
	}
	if err := json.Unmarshal(result.ServerInfo, &server); err != nil {
		return nil, invalid("serverInfo: " + err.Error())
	}
	if server.Name == nil || server.Version == nil {
		return nil, invalid("serverInfo requires a name and a version")
	}
	if !slices.Contains(supportedProtocolVersions, *result.ProtocolVersion) {
		return nil, &protocolError{message: "Server's protocol version is not supported: " + *result.ProtocolVersion}
	}
	return &initializeResult{protocolVersion: *result.ProtocolVersion, serverName: *server.Name, serverVersion: *server.Version}, nil
}

func isJSONObject(raw json.RawMessage) bool {
	trimmed := bytes.TrimSpace(raw)
	return len(trimmed) > 0 && trimmed[0] == '{'
}

// ---------- 归类 ----------

type classified struct {
	code    string
	message string
}

var connectionFailure = regexp.MustCompile(`ECONNREFUSED|ENOTFOUND|ECONNRESET|EHOSTUNREACH|connection refused|no such host|connection reset|host is unreachable|network is unreachable|tls: |x509: `)
var protocolFailure = regexp.MustCompile(`(?i)protocol version|invalid initialize result|unknown message type`)

func timedOut(err error) bool {
	var netErr net.Error
	return errors.As(err, &netErr) && netErr.Timeout() || errors.Is(err, context.DeadlineExceeded) || errors.Is(err, os.ErrDeadlineExceeded)
}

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
	// 写 stdin 时子进程那头已经关了：进程退出，不是未知错误
	if transportKind == "stdio" && (closedEarly || isBrokenPipe(err) || errors.Is(err, os.ErrClosed)) {
		return classified{"process_exited", message}
	}
	// fetch 失败（DNS、拒绝连接、TLS 握手……）一律算连不上，超时除外；与 TS 对 "fetch failed" 的归类相同
	var fetch *fetchError
	if errors.As(err, &fetch) {
		if timedOut(fetch.err) {
			return classified{"timeout", message}
		}
		return classified{"connection_refused", message}
	}
	var execErr *exec.Error
	if errors.As(err, &execErr) && errors.Is(execErr.Err, exec.ErrNotFound) || errors.Is(err, os.ErrNotExist) {
		return classified{"command_not_found", message}
	}
	var protocol *protocolError
	if errors.As(err, &protocol) || protocolFailure.MatchString(message) {
		return classified{"protocol_error", message}
	}
	if timedOut(err) {
		return classified{"timeout", message}
	}
	var opErr *net.OpError
	if errors.As(err, &opErr) || connectionFailure.MatchString(message) {
		return classified{"connection_refused", message}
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
	stderrOf := func() string { return "" }
	if server.Transport == "stdio" {
		stdio, err := newStdioTransport(bounded, server, opts)
		if err != nil {
			return failure(err, server.Transport, false, ""), nil
		}
		stderrOf = stdio.tail.String
		conn = stdio
	} else {
		http, err := newHTTPTransport(server, secrets)
		if err != nil {
			return failure(err, server.Transport, false, ""), nil
		}
		conn = http
	}
	defer conn.close()
	raw, err := conn.request(bounded, "initialize", map[string]any{"protocolVersion": latestProtocolVersion, "capabilities": map[string]any{}, "clientInfo": info})
	if err != nil {
		return failure(err, server.Transport, conn.closedEarly(), stderrOf()), nil
	}
	initialized, err := parseInitializeResult(raw)
	if err != nil {
		return failure(err, server.Transport, conn.closedEarly(), stderrOf()), nil
	}
	conn.setProtocolVersion(initialized.protocolVersion)
	if err := conn.notify(bounded, "notifications/initialized", nil); err != nil {
		return failure(err, server.Transport, conn.closedEarly(), stderrOf()), nil
	}
	tools := []map[string]any{}
	cursor := ""
	for {
		// 第一页不带 params，与 SDK 的 listTools() 相同
		var params any
		if cursor != "" {
			params = map[string]any{"cursor": cursor}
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
			return failure(&protocolError{message: "invalid tools/list result: " + err.Error()}, server.Transport, conn.closedEarly(), stderrOf()), nil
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
	result := map[string]any{"ok": true, "server": map[string]any{"name": initialized.serverName, "version": initialized.serverVersion}, "tools": tools}
	return finish(result, stderrOf()), nil
}
