/**
 * [INPUT]: 依赖帧传输、方法路由与连接 context。
 * [OUTPUT]: 提供双向 JSON-RPC、连接登记、逐请求守卫、通知参数预算与共享正文编码；关闭后不再新增等待者。
 * [POS]: ACP 的传输无关核心；关闭开始即取消 context，Closed 在清理完成后关闭。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package jsonrpc

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/wtf8"
)

// Transport 是一帧一条消息的双向通道；WebSocket 与 stdio 各自实现。
type Transport interface {
	// Read 返回下一条文本帧；连接结束时返回错误
	Read(ctx context.Context) ([]byte, error)
	Write(ctx context.Context, data []byte) error
	Close() error
}

// Handler 处理一个方法：返回结果（会被 JSON 编码）或错误（*Error 原样回，其它包成 Internal error）。
type Handler func(ctx context.Context, conn *Conn, params json.RawMessage) (any, error)

// Router 是方法名到处理函数的表。
type Router struct {
	methods map[string]Handler
}

func NewRouter() *Router { return &Router{methods: map[string]Handler{}} }

func (r *Router) Handle(method string, handler Handler) {
	if _, dup := r.methods[method]; dup {
		panic("jsonrpc: duplicate handler for " + method)
	}
	r.methods[method] = handler
}

func (r *Router) lookup(method string) (Handler, bool) {
	handler, ok := r.methods[method]
	return handler, ok
}

// Guarded 复用方法实现，为此连接增加逐请求检查；不会修改原路由。
func (r *Router) Guarded(check func(context.Context, *Conn, string, json.RawMessage) error) *Router {
	out := NewRouter()
	for method, handler := range r.methods {
		out.methods[method] = func(ctx context.Context, conn *Conn, params json.RawMessage) (any, error) {
			if err := check(ctx, conn, method, params); err != nil {
				return nil, err
			}
			return handler(ctx, conn, params)
		}
	}
	return out
}

// writeTimeout 是一帧写出的上限；本机回环上 256 MiB 也用不了这么久
const writeTimeout = 30 * time.Second

// Conn 是一条 JSON-RPC 连接：收对端的请求与通知按 Router 分发，自己也能向对端发请求与通知。
// 写出的消息按调用顺序落到传输层；每个收到的请求在自己的 goroutine 里处理。
type Conn struct {
	transport Transport
	router    *Router
	ctx       context.Context
	cancel    context.CancelFunc
	writeMu   sync.Mutex
	nextID    atomic.Int64
	pendingMu sync.Mutex
	pending   map[string]chan *Message
	closed    chan struct{}
	closeOnce sync.Once
	// State 是连接级的自定义状态（角色、订阅），由上层解释
	State sync.Map
	// onClose 在读循环结束后调用一次；在读循环启动前就定下，连接立刻断开也不会漏掉
	onClose func(c *Conn)
}

// Serve 起一条连接并开始读；onClose（可为 nil）在连接结束时带着这条连接调用一次。返回后调用方用 Closed() 等它结束。
func Serve(ctx context.Context, transport Transport, router *Router, onClose func(c *Conn)) *Conn {
	return ServePrepared(ctx, transport, router, onClose, nil)
}

// ServePrepared 在启动读取前完成角色和订阅登记，第一帧不能越过连接身份初始化。
func ServePrepared(ctx context.Context, transport Transport, router *Router, onClose, prepare func(c *Conn)) *Conn {
	ctx, cancel := context.WithCancel(ctx)
	c := &Conn{transport: transport, router: router, ctx: ctx, cancel: cancel, pending: map[string]chan *Message{}, closed: make(chan struct{}), onClose: onClose}
	if prepare != nil {
		prepare(c)
	}
	go c.readLoop()
	return c
}

// Closed 在连接结束后关闭。
func (c *Conn) Closed() <-chan struct{} { return c.closed }

// Context 随连接结束而取消。
func (c *Conn) Context() context.Context { return c.ctx }

// Close 主动断开。
func (c *Conn) Close() {
	c.cancel()
	_ = c.transport.Close()
}

func (c *Conn) finish() {
	c.closeOnce.Do(func() {
		c.cancel()
		_ = c.transport.Close()
		c.pendingMu.Lock()
		for key, ch := range c.pending {
			ch <- &Message{Error: &Error{Code: CodeAuthRequired, Message: "connection_closed"}}
			delete(c.pending, key)
		}
		c.pendingMu.Unlock()
		if c.onClose != nil {
			c.onClose(c)
		}
		close(c.closed)
	})
}

func (c *Conn) readLoop() {
	defer c.finish()
	for {
		data, err := c.transport.Read(c.ctx)
		if err != nil {
			return
		}
		c.receive(data)
	}
}

func (c *Conn) receive(data []byte) {
	// 与 SDK 的 ndJsonStream 一致：解析不了的帧回 Parse error，不是对象的回 Invalid Request
	var probe any
	if err := json.Unmarshal(data, &probe); err != nil {
		c.send(&Message{JSONRPC: "2.0", ID: json.RawMessage("null"), Error: &Error{Code: CodeParseError, Message: "Parse error"}})
		return
	}
	if _, ok := probe.(map[string]any); !ok {
		c.send(&Message{JSONRPC: "2.0", ID: json.RawMessage("null"), Error: &Error{Code: CodeInvalidRequest, Message: "Invalid Request"}})
		return
	}
	var message Message
	if err := json.Unmarshal(data, &message); err != nil {
		c.send(&Message{JSONRPC: "2.0", ID: json.RawMessage("null"), Error: &Error{Code: CodeInvalidRequest, Message: "Invalid Request"}})
		return
	}
	hasID := len(message.ID) > 0 && string(message.ID) != "null"
	switch {
	case message.Method != "" && hasID:
		go c.dispatch(&message)
	case message.Method != "":
		go c.dispatch(&message)
	case hasID:
		c.deliver(&message)
	default:
		c.send(&Message{JSONRPC: "2.0", ID: json.RawMessage("null"), Error: &Error{Code: CodeInvalidRequest, Message: "Invalid Request"}})
	}
}

func (c *Conn) dispatch(request *Message) {
	handler, ok := c.router.lookup(request.Method)
	hasID := len(request.ID) > 0 && string(request.ID) != "null"
	if !ok {
		if hasID {
			c.send(&Message{JSONRPC: "2.0", ID: request.ID, Error: MethodNotFound(request.Method)})
		}
		return
	}
	result, err := handler(c.ctx, c, request.Params)
	if !hasID {
		return
	}
	if err != nil {
		c.send(&Message{JSONRPC: "2.0", ID: request.ID, Error: AsError(err)})
		return
	}
	encoded, marshalErr := json.Marshal(fillNilSlices(result))
	if marshalErr != nil {
		c.send(&Message{JSONRPC: "2.0", ID: request.ID, Error: Internal("result is not serializable")})
		return
	}
	if result == nil {
		encoded = json.RawMessage("null")
	}
	c.send(&Message{JSONRPC: "2.0", ID: request.ID, Result: encoded})
}

func (c *Conn) deliver(response *Message) {
	c.pendingMu.Lock()
	ch, ok := c.pending[string(response.ID)]
	if ok {
		delete(c.pending, string(response.ID))
	}
	c.pendingMu.Unlock()
	if ok {
		ch <- response
	}
}

func (c *Conn) send(message *Message) {
	if c.ctx.Err() != nil {
		return
	}
	// 错误里的 data 同样不能带 null 数组
	data, err := marshal(fillNilSlices(message).(*Message))
	if err != nil {
		return
	}
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	// 远程传输在此只入有界队列；本机同步传输仍保留写入期限。
	ctx, cancel := context.WithTimeout(c.ctx, writeTimeout)
	defer cancel()
	if err := c.transport.Write(ctx, data); err != nil {
		c.cancel()
	}
}

// Notify 给对端发通知。
func (c *Conn) Notify(method string, params any) {
	c.NotifyWithin(method, params, 0)
}

// NotifyWithin 在参数超过预算时返回 false，不发送半条通知。零预算沿用普通通知。
func (c *Conn) NotifyWithin(method string, params any, maxBytes int) bool {
	if c.ctx.Err() != nil {
		return true
	}
	encoded, err := json.Marshal(fillNilSlices(params))
	if err != nil {
		return true
	}
	if maxBytes > 0 && len(encoded) > maxBytes {
		return false
	}
	c.send(&Message{JSONRPC: "2.0", Method: method, Params: encoded})
	return true
}

// Request 给对端发请求并等应答；连接断开时以 connection_closed 失败。
func (c *Conn) Request(ctx context.Context, method string, params any) (json.RawMessage, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if c.ctx.Err() != nil {
		return nil, errors.New("connection_closed")
	}
	encoded, err := json.Marshal(fillNilSlices(params))
	if err != nil {
		return nil, err
	}
	id := c.nextID.Add(1)
	key := strconv.FormatInt(id, 10)
	ch := make(chan *Message, 1)
	c.pendingMu.Lock()
	if c.ctx.Err() != nil {
		c.pendingMu.Unlock()
		return nil, errors.New("connection_closed")
	}
	c.pending[key] = ch
	c.pendingMu.Unlock()
	c.send(&Message{JSONRPC: "2.0", ID: json.RawMessage(key), Method: method, Params: encoded})
	select {
	case response := <-ch:
		if response.Error != nil {
			return nil, response.Error
		}
		return response.Result, nil
	case <-ctx.Done():
		c.pendingMu.Lock()
		delete(c.pending, key)
		c.pendingMu.Unlock()
		return nil, ctx.Err()
	case <-c.closed:
		return nil, errors.New("connection_closed")
	}
}

// marshal 与 JSON.stringify 一致：不转义 HTML 字符，落单的代理码元写成 \uXXXX。
func marshal(value any) ([]byte, error) {
	var buffer bytes.Buffer
	encoder := json.NewEncoder(&buffer)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(value); err != nil {
		return nil, err
	}
	out := buffer.Bytes()
	return wtf8.Restore(out[:len(out)-1]), nil
}

// Encode 让数据通道与 ACP 共用数组、HTML 字符和 Unicode 的编码规则。
func Encode(value any) ([]byte, error) { return marshal(fillNilSlices(value)) }
