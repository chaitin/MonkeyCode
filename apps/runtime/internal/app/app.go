// Package app 是 runtime 的组合根：对客户端讲 ACP（JSON-RPC 方法路由），对内驱动引擎、存储与同步。
// 方法表以 packages/protocol/src/methods.ts 为准，契约套件（packages/contract）按金样核对每个方法的应答。
package app

import (
	"context"
	"encoding/json"
	"sync"

	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

// Version 由构建注入；契约金样里它被归一化成 <version>。
var Version = "0.1.0"

// ProtocolVersion 是 ACP 协议版本。
const ProtocolVersion = 1

// Options 是组合根的依赖。
type Options struct {
	ProfileDir string
	EngineBin  string
	ServerURL  string
	UserID     string
	Log        func(line string)
}

// App 持有所有连接与子系统。
type App struct {
	opts   Options
	router *jsonrpc.Router
	store  *store.Store
	conns  sync.Map // *jsonrpc.Conn → *Client
}

// Client 是一条连接的登记：initialize 里声明的角色与订阅。
type Client struct {
	Capability       bool
	MessageSnapshots bool
}

// New 建组合根并登记全部方法。
func New(opts Options) (*App, error) {
	a := &App{opts: opts, router: jsonrpc.NewRouter()}
	sessions, err := store.NewStore(opts.ProfileDir, func(id string, err error) { a.log("session " + id + ": " + err.Error()) })
	if err != nil {
		return nil, err
	}
	a.store = sessions
	a.registerACP()
	a.registerSessionReads()
	return a, nil
}

func (a *App) log(line string) {
	if a.opts.Log != nil {
		a.opts.Log(line)
	}
}

// Connect 接手一条通过检查的连接。
func (a *App) Connect(ctx context.Context, transport jsonrpc.Transport) *jsonrpc.Conn {
	conn := jsonrpc.Serve(ctx, transport, a.router)
	a.conns.Store(conn, &Client{})
	conn.OnClose = func() { a.conns.Delete(conn) }
	return conn
}

func (a *App) client(conn *jsonrpc.Conn) *Client {
	if value, ok := a.conns.Load(conn); ok {
		return value.(*Client)
	}
	return &Client{}
}

// Shutdown 收尾：断开所有连接，关会话与引擎。
func (a *App) Shutdown(ctx context.Context) {
	a.conns.Range(func(key, _ any) bool {
		key.(*jsonrpc.Conn).Close()
		return true
	})
	a.store.FlushAll()
}

type initializeParams struct {
	ProtocolVersion    int `json:"protocolVersion"`
	ClientCapabilities struct {
		Meta struct {
			Role             string `json:"role"`
			MessageSnapshots bool   `json:"messageSnapshots"`
		} `json:"_meta"`
	} `json:"clientCapabilities"`
}

func (a *App) registerACP() {
	a.router.Handle("initialize", func(ctx context.Context, conn *jsonrpc.Conn, params json.RawMessage) (any, error) {
		var p initializeParams
		if len(params) > 0 {
			if err := json.Unmarshal(params, &p); err != nil {
				return nil, jsonrpc.InvalidParams("params_object_required")
			}
		}
		client := a.client(conn)
		client.MessageSnapshots = p.ClientCapabilities.Meta.MessageSnapshots
		client.Capability = p.ClientCapabilities.Meta.Role == "capability"
		return map[string]any{
			"protocolVersion": ProtocolVersion,
			"agentCapabilities": map[string]any{
				"loadSession":         true,
				"promptCapabilities":  map[string]any{"image": false, "embeddedContext": true},
				"sessionCapabilities": map[string]any{"list": map[string]any{}, "delete": map[string]any{}, "close": map[string]any{}},
				// 在线能力：界面据此决定显示哪些入口
				"_meta": map[string]any{"capabilities": map[string]any{}},
			},
			"agentInfo": map[string]any{"name": "monkeyai-runtime", "version": Version},
		}, nil
	})
	a.router.Handle("authenticate", func(ctx context.Context, conn *jsonrpc.Conn, params json.RawMessage) (any, error) {
		return map[string]any{}, nil
	})
	// TODO(S4): 控制面目录同步还没移植；先应答，让场景的准备步骤能过
	a.router.Handle("_monkeyai/config/sync", func(ctx context.Context, conn *jsonrpc.Conn, params json.RawMessage) (any, error) {
		return map[string]any{}, nil
	})
	a.router.Handle("session/new", func(ctx context.Context, conn *jsonrpc.Conn, params json.RawMessage) (any, error) {
		// 没有账号就没有模型目录：会话建不起来，原因是契约的一部分
		return nil, jsonrpc.InvalidParams("model_unavailable")
	})
}
