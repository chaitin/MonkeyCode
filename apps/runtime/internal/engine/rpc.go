/**
 * [INPUT]: 依赖引擎子进程的 NDJSON 管道、context 和 UTF-8 修复。
 * [OUTPUT]: 提供可取消的 RPC 调用、通知及迟到回复分派，原样传递引擎配置。 保留结构化错误数据供目标控制分类。
 * [POS]: 引擎适配器的 stdio 传输层；网络请求由引擎按收到的地址和 TLS 参数发起。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package engine

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os/exec"
	"strconv"
	"sync"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/wtf8"
)

// ohmyagent --stdio 的 NDJSON JSON-RPC 2.0 客户端：一行一个 JSON，请求带 id，通知没有 id。

// RPCError 是引擎返回的错误。
type RPCError struct {
	Code    int
	Message string
	Data    json.RawMessage
}

func (e *RPCError) Error() string { return e.Message }

// TimeoutError：引擎在限定时间内没有回复；调用方按方法决定是重试、放弃还是重启引擎。
type TimeoutError struct {
	Method  string
	Timeout time.Duration
}

func (e *TimeoutError) Error() string {
	return fmt.Sprintf("engine did not answer %s within %dms", e.Method, e.Timeout.Milliseconds())
}

// WireReason 让界面把"引擎没在预算内回复"翻译成人话（internal/jsonrpc 的 Reasoned）；
// 引擎原文只进运行日志，不摆给用户。
func (e *TimeoutError) WireReason() string { return "engine_no_response" }

// LateReply 是超时之后才到的回复。
type LateReply struct {
	Result json.RawMessage
	Err    error
}

type pending struct {
	method    string
	sessionID string
	result    chan json.RawMessage
	err       chan error
	onLate    func(reply LateReply)
	timedOut  bool
}

type rawMessage struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method,omitempty"`
	Params  json.RawMessage `json:"params,omitempty"`
	Result  json.RawMessage `json:"result,omitempty"`
	Error   *struct {
		Code    int             `json:"code"`
		Message string          `json:"message"`
		Data    json.RawMessage `json:"data"`
	} `json:"error,omitempty"`
}

// rpc 是一条引擎子进程连接。
type rpc struct {
	cmd     *exec.Cmd
	stdin   io.WriteCloser
	writeMu sync.Mutex
	mu      sync.Mutex
	nextID  int64
	pending map[int64]*pending
	closed  bool
	exited  chan struct{}
	code    int

	onExchange     func(exchange Exchange)
	onNotification func(method string, params json.RawMessage, message json.RawMessage)
	onStderr       func(line string)
	onExit         func(code int)
}

func spawn(bin string, args []string, env []string, onExchange func(Exchange), onNotification func(string, json.RawMessage, json.RawMessage), onStderr func(string), onExit func(int)) (*rpc, error) {
	cmd := exec.Command(bin, args...)
	cmd.Env = env
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	started := false
	defer func() {
		if !started {
			_ = stdin.Close()
		}
	}()
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	defer func() {
		if !started {
			_ = stdout.Close()
		}
	}()
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return nil, err
	}
	defer func() {
		if !started {
			_ = stderr.Close()
		}
	}()
	r := &rpc{cmd: cmd, stdin: stdin, pending: map[int64]*pending{}, exited: make(chan struct{}), onExchange: onExchange, onNotification: onNotification, onStderr: onStderr, onExit: onExit}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	started = true
	go r.readStderr(stderr)
	go r.readStdout(stdout)
	return r, nil
}

func (r *rpc) pid() int {
	if r.cmd.Process == nil {
		return 0
	}
	return r.cmd.Process.Pid
}

func (r *rpc) readStderr(reader io.Reader) {
	scanner := bufio.NewScanner(reader)
	scanner.Buffer(make([]byte, 1024*1024), 1024*1024)
	for scanner.Scan() {
		r.onStderr(scanner.Text())
	}
}

func (r *rpc) readStdout(reader io.Reader) {
	scanner := bufio.NewScanner(reader)
	scanner.Buffer(make([]byte, 1024*1024), 256*1024*1024)
	for scanner.Scan() {
		line := scanner.Bytes()
		if len(line) == 0 {
			continue
		}
		copied := make([]byte, len(line))
		copy(copied, line)
		r.handleLine(copied)
	}
	code := 0
	if err := r.cmd.Wait(); err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) {
			code = exitErr.ExitCode()
		} else {
			code = -1
		}
	}
	r.finish(code)
}

func (r *rpc) finish(code int) {
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return
	}
	r.closed = true
	r.code = code
	entries := r.pending
	r.pending = map[int64]*pending{}
	r.mu.Unlock()
	err := fmt.Errorf("engine exited with code %d", code)
	for _, entry := range entries {
		if entry.timedOut {
			if entry.onLate != nil {
				entry.onLate(LateReply{Err: err})
			}
		} else {
			entry.err <- err
		}
	}
	close(r.exited)
	r.onExit(code)
}

func (r *rpc) handleLine(line []byte) {
	var message rawMessage
	if err := json.Unmarshal(wtf8.Sanitize(line), &message); err != nil {
		text := string(line)
		if len(text) > 200 {
			text = text[:200]
		}
		r.onStderr("unparseable line: " + text)
		return
	}
	hasID := len(message.ID) > 0 && string(message.ID) != "null"
	if hasID && message.Method == "" {
		id, err := strconv.ParseInt(string(message.ID), 10, 64)
		if err != nil {
			return
		}
		r.mu.Lock()
		entry, ok := r.pending[id]
		late := false
		if ok {
			delete(r.pending, id)
			// 放弃的一方只在条目还在表里时设 timedOut：读和删在同一把锁里，归属就此定下
			late = entry.timedOut
		}
		r.mu.Unlock()
		// 已超时或已被拒绝的请求，其迟到回复不再有人等
		if !ok {
			return
		}
		if entry.sessionID != "" {
			r.onExchange(Exchange{SessionID: entry.sessionID, Direction: "in", Message: json.RawMessage(line), RequestMethod: entry.method})
		}
		var replyErr error
		if message.Error != nil {
			replyErr = &RPCError{Code: message.Error.Code, Message: message.Error.Message, Data: message.Error.Data}
		}
		if late {
			if entry.onLate != nil {
				entry.onLate(LateReply{Result: message.Result, Err: replyErr})
			}
			return
		}
		if replyErr != nil {
			entry.err <- replyErr
		} else {
			entry.result <- message.Result
		}
		return
	}
	if message.Method != "" {
		r.onNotification(message.Method, message.Params, json.RawMessage(line))
	}
}

// callOptions 是一次请求的超时与迟到回复处理。
type callOptions struct {
	timeout time.Duration
	onLate  func(reply LateReply)
}

func (r *rpc) call(ctx context.Context, method string, params any, sessionID string, options callOptions) (json.RawMessage, error) {
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return nil, errors.New("engine is not running")
	}
	r.nextID++
	id := r.nextID
	entry := &pending{method: method, sessionID: sessionID, result: make(chan json.RawMessage, 1), err: make(chan error, 1), onLate: options.onLate}
	r.pending[id] = entry
	r.mu.Unlock()
	if params == nil {
		params = map[string]any{}
	}
	encodedParams, err := json.Marshal(params)
	if err != nil {
		return nil, err
	}
	line, err := json.Marshal(rawMessage{JSONRPC: "2.0", ID: json.RawMessage(strconv.FormatInt(id, 10)), Method: method, Params: encodedParams})
	if err != nil {
		return nil, err
	}
	line = wtf8.Restore(line)
	// 同步观察者先持久化；失败时不能把未经记录的用户操作送往引擎
	if sessionID != "" {
		r.onExchange(Exchange{SessionID: sessionID, Direction: "out", Message: json.RawMessage(line)})
	}
	// forget 放弃等待，与回复的交付在同一把锁里原子地分出归属：条目还在表里，就由放弃的这一方处置——
	// 要接迟到回复的留在表里（回复到达或引擎退出时交给 onLate），其余的删掉；返回 true。
	// 条目已经不在，说明回复（或引擎退出的错误）已经交给了这次调用：返回 false，调用方照常取走它，
	// 不然回复两头落空，放弃的 session/create 就没人去销毁那个已经建好的实例
	forget := func(late bool) bool {
		r.mu.Lock()
		defer r.mu.Unlock()
		current, ok := r.pending[id]
		if !ok || current != entry {
			return false
		}
		if late && entry.onLate != nil {
			entry.timedOut = true
		} else {
			delete(r.pending, id)
		}
		return true
	}
	// delivered 取走已经交给这次调用的回复；条目离开等待表时结果一定会送进通道
	delivered := func() (json.RawMessage, error) {
		select {
		case result := <-entry.result:
			return result, nil
		case err := <-entry.err:
			return nil, err
		}
	}
	// timedOut 记下这次调用自己放弃了等待：界面上只剩一句原因码，引擎原文得留在运行日志里，
	// 不然"引擎没回复"这类问题只能靠猜（谁没回复、等了多久都在这一行）
	timedOut := func() error {
		err := &TimeoutError{Method: method, Timeout: options.timeout}
		r.onStderr(err.Error())
		return err
	}
	var timer <-chan time.Time
	if options.timeout > 0 {
		t := time.NewTimer(options.timeout)
		defer t.Stop()
		timer = t.C
	}
	// 写 stdin 也在超时与取消的覆盖之内：引擎不读、管道写满时，写会一直阻塞，拿着写锁的这次请求和后面等锁的请求都卡死，
	// 连取消都发不出去。写在自己的 goroutine 里做，等不到就放弃等待；它之后写完（或写失败）时自行收尾
	written := make(chan error, 1)
	go func() {
		r.writeMu.Lock()
		_, err := r.stdin.Write(append(line, '\n'))
		r.writeMu.Unlock()
		if err != nil {
			r.onStderr("stdin error: " + err.Error())
			r.kill()
		}
		written <- err
	}()
	select {
	case err := <-written:
		if err != nil {
			if forget(false) {
				return nil, err
			}
			return delivered()
		}
	case <-timer:
		if forget(true) {
			return nil, timedOut()
		}
		return delivered()
	case <-ctx.Done():
		// 请求可能已经送到或稍后才送到引擎：取消的调用方同样要接迟到回复（放弃的 session/create 要销毁迟到建好的实例）
		if forget(true) {
			return nil, ctx.Err()
		}
		return delivered()
	}
	select {
	case result := <-entry.result:
		return result, nil
	case err := <-entry.err:
		return nil, err
	case <-timer:
		if forget(true) {
			return nil, timedOut()
		}
		return delivered()
	case <-ctx.Done():
		if forget(true) {
			return nil, ctx.Err()
		}
		return delivered()
	}
}

// close 关 stdin：引擎会等在途请求完成后自己退出。
func (r *rpc) close() {
	r.mu.Lock()
	closed := r.closed
	r.mu.Unlock()
	if !closed {
		_ = r.stdin.Close()
	}
}

func (r *rpc) kill() {
	r.mu.Lock()
	closed := r.closed
	r.mu.Unlock()
	if !closed && r.cmd.Process != nil {
		_ = r.cmd.Process.Kill()
	}
}
