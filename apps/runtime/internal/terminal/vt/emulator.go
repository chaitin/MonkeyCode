// [INPUT]: 依赖锁定 xterm 内核、Goja、两端一致的滚动历史及解析资源预算。
// [OUTPUT]: 提供可取消初始化与尺寸重排的 Emulator；各操作独立限时并返回协议应答。
// [POS]: 每个 PTY 独立的内存状态；只执行随包代码，不向解释器暴露文件或网络。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package vt

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/base64"
	"errors"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/chaitin/MonkeyAI/runtime/internal/terminal/pty"
	"github.com/dop251/goja"
)

const (
	Profile           = "xterm6-unicode15-v2"
	Scrollback        = 2000
	MaxStateBytes     = 32 * 1024 * 1024
	MaxFrameBytes     = 16 * 1024
	parseTimeout      = 500 * time.Millisecond
	resizeTimeout     = 5 * time.Second
	initializeTimeout = 2 * time.Second
)

var (
	ErrProtocol = errors.New("terminal_protocol_failed")
	ErrClosed   = errors.New("terminal_exited")
)

//go:embed bootstrap.js
var bootstrap string

//go:embed assets/headless.js
var headless string

//go:embed assets/unicode.js
var unicodeAddon string

//go:embed bridge.js
var bridge string

var compiled = sync.OnceValues(func() (*goja.Program, error) {
	source := bootstrap + "\n" + headless + "\nvar Terminal=module.exports.Terminal;module={exports:{}};exports=module.exports;\n" + unicodeAddon + "\nvar UnicodeGraphemesAddon=module.exports.UnicodeGraphemesAddon;\n" + bridge
	return goja.Compile("terminal-vt.js", source, true)
})

func Available() error { _, err := compiled(); return err }

type Emulator struct {
	pending      []byte
	mu           sync.Mutex
	vm           *goja.Runtime
	feed, resize goja.Callable
	closed       atomic.Bool
	closeOnce    sync.Once
	guard        guard
	memory       int64
}

func New(size pty.Size) (*Emulator, error) { return NewContext(context.Background(), size) }

func NewContext(parent context.Context, size pty.Size) (*Emulator, error) {
	if !size.Valid() {
		return nil, pty.ErrSize
	}
	ctx, cancel := context.WithTimeout(parent, initializeTimeout)
	defer cancel()
	program, err := compiled()
	if err != nil {
		return nil, errors.Join(ErrProtocol, err)
	}
	e := &Emulator{vm: goja.New()}
	e.vm.SetMaxCallStackSize(512)
	// atob 返回 Latin-1 字节字符串；直接转换任意 UTF-8 字节会损坏 Unicode Trie。
	_ = e.vm.Set("atob", func(input string) string {
		if len(input) > 1024*1024 {
			panic(e.vm.NewGoError(ErrProtocol))
		}
		data, err := base64.StdEncoding.DecodeString(input)
		if err != nil {
			panic(e.vm.NewGoError(ErrProtocol))
		}
		runes := make([]rune, len(data))
		for i, b := range data {
			runes[i] = rune(b)
		}
		return string(runes)
	})
	if _, err = e.invokeContext(ctx, func() (goja.Value, error) { return e.vm.RunProgram(program) }); err != nil {
		return nil, err
	}
	init, ok := goja.AssertFunction(e.vm.Get("__init"))
	if !ok {
		return nil, ErrProtocol
	}
	value, err := e.invokeContext(ctx, func() (goja.Value, error) {
		return init(goja.Undefined(), e.vm.ToValue(size.Cols), e.vm.ToValue(size.Rows), e.vm.ToValue(Scrollback))
	})
	if err != nil {
		return nil, err
	}
	if _, err = e.result(value); err != nil {
		return nil, err
	}
	if e.feed, ok = goja.AssertFunction(e.vm.Get("__feed")); !ok {
		return nil, ErrProtocol
	}
	if e.resize, ok = goja.AssertFunction(e.vm.Get("__resize")); !ok {
		return nil, ErrProtocol
	}
	return e, nil
}

func (e *Emulator) invoke(call func() (goja.Value, error)) (goja.Value, error) {
	ctx, cancel := context.WithTimeout(context.Background(), parseTimeout)
	defer cancel()
	return e.invokeContext(ctx, call)
}

func (e *Emulator) invokeContext(ctx context.Context, call func() (goja.Value, error)) (goja.Value, error) {
	if err := ctx.Err(); err != nil {
		return nil, errors.Join(ErrProtocol, err)
	}
	vm := e.vm
	fired := make(chan struct{})
	stop := context.AfterFunc(ctx, func() { vm.Interrupt(ErrProtocol); close(fired) })
	value, err := call()
	if !stop() {
		<-fired
	}
	vm.ClearInterrupt()
	if e.closed.Load() {
		return nil, ErrClosed
	}
	if ctx.Err() != nil {
		return nil, errors.Join(ErrProtocol, ctx.Err())
	}
	if err != nil {
		return nil, errors.Join(ErrProtocol, err)
	}
	return value, nil
}

func (e *Emulator) result(value goja.Value) ([][]byte, error) {
	object := value.ToObject(e.vm)
	e.memory = object.Get("memory").ToInteger()
	if e.memory > MaxStateBytes || e.memory < 0 {
		return nil, ErrProtocol
	}
	var messages []string
	if err := e.vm.ExportTo(object.Get("replies"), &messages); err != nil {
		return nil, ErrProtocol
	}
	if len(messages) > 128 {
		return nil, ErrProtocol
	}
	total := 0
	output := make([][]byte, 0, len(messages))
	for _, message := range messages {
		total += len(message)
		if len(message) > 4096 || total > 16384 {
			return nil, ErrProtocol
		}
		output = append(output, []byte(message))
	}
	return output, nil
}

func (e *Emulator) Write(data []byte) ([][]byte, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.closed.Load() {
		return nil, ErrClosed
	}
	if len(data) > MaxFrameBytes {
		return nil, ErrProtocol
	}
	if err := e.guard.check(data); err != nil {
		return nil, err
	}
	// xterm 在仅含半个 UTF-8 字符的 write 中会清除字素连接状态。
	// 两端都保留未完成字节，避免空解码块破坏跨帧的 emoji/组合字符。
	complete := append(bytes.Clone(e.pending), data...)
	end := 0
	for end < len(complete) && utf8.FullRune(complete[end:]) {
		_, n := utf8.DecodeRune(complete[end:])
		end += n
	}
	e.pending = bytes.Clone(complete[end:])
	if end == 0 {
		return nil, nil
	}
	buffer := e.vm.NewArrayBuffer(complete[:end])
	value, err := e.invoke(func() (goja.Value, error) { return e.feed(goja.Undefined(), e.vm.ToValue(buffer)) })
	if err != nil {
		return nil, err
	}
	return e.result(value)
}

// Flush 只用于输出结束；未完成的最终 UTF-8 字节按替换字符显示。
func (e *Emulator) Flush() ([][]byte, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.closed.Load() {
		return nil, ErrClosed
	}
	if len(e.pending) == 0 {
		return nil, nil
	}
	e.pending = nil
	buffer := e.vm.NewArrayBuffer([]byte("\ufffd"))
	value, err := e.invoke(func() (goja.Value, error) { return e.feed(goja.Undefined(), e.vm.ToValue(buffer)) })
	if err != nil {
		return nil, err
	}
	return e.result(value)
}

func (e *Emulator) Resize(parent context.Context, size pty.Size) ([][]byte, error) {
	if !size.Valid() {
		return nil, pty.ErrSize
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.closed.Load() {
		return nil, ErrClosed
	}
	// 历史重排的工作量大于单帧解析；关闭终端时由调用方 context 立即中断。
	ctx, cancel := context.WithTimeout(parent, resizeTimeout)
	defer cancel()
	value, err := e.invokeContext(ctx, func() (goja.Value, error) {
		return e.resize(goja.Undefined(), e.vm.ToValue(size.Cols), e.vm.ToValue(size.Rows))
	})
	if err != nil {
		return nil, err
	}
	return e.result(value)
}

func (e *Emulator) Memory() int64 { e.mu.Lock(); defer e.mu.Unlock(); return e.memory }

func (e *Emulator) Close() {
	e.closeOnce.Do(func() {
		e.closed.Store(true)
		e.vm.Interrupt(ErrClosed)
		e.mu.Lock()
		defer e.mu.Unlock()
		e.vm, e.feed, e.resize = nil, nil, nil
		e.memory = 0
	})
}
