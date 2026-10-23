// [INPUT]: 依赖已验证访问身份、显式只读回调及 HTTP 响应。
// [OUTPUT]: 提供有界正文读取与权限检查；会话读取报告阶段、字节与写出失败。
// [POS]: 数据通道的只读边界；方法白名单由入口提供，不注册观察连接。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
)

const readMaxBytes = 256 << 20

type readonlyQuery func(context.Context, json.RawMessage) (any, error)

func (a *App) sessionReadRoute(method string, read readonlyQuery) {
	a.sessionHTTPReader(method, read)
	a.router.Handle(method, func(ctx context.Context, _ *jsonrpc.Conn, raw json.RawMessage) (any, error) { return read(ctx, raw) })
}

// 只注册 HTTP 读取，不覆盖同名 ACP 写入口。
func (a *App) sessionHTTPReader(method string, read readonlyQuery) {
	if a.sessionReaders == nil {
		a.sessionReaders = map[string]readonlyQuery{}
	}
	a.initReadHTTP()
	a.sessionReaders[method] = read
}

func (a *App) initReadHTTP() {
	if a.readSlots == nil {
		a.readSlots = make(chan struct{}, 4)
	}
}

func (a *App) sessionReadHTTP(w http.ResponseWriter, r *http.Request, auth *access.Context) {
	a.readHTTP(w, r, auth, access.SessionRead, "session", a.sessionReaders)
}

func (a *App) readHTTP(w http.ResponseWriter, r *http.Request, auth *access.Context, scope, kind string, readers map[string]readonlyQuery) {
	var trace *sessionReadTrace
	slots := a.readSlots
	if kind == "interaction" {
		slots = a.interactionReadSlots
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	fail := func(status int, err error) {
		trace.failure(status, err)
		data, encodeErr := jsonrpc.Encode(map[string]any{"error": jsonrpc.AsError(err)})
		if encodeErr != nil {
			w.WriteHeader(status)
			trace.failure(status, encodeErr)
			return
		}
		if trace != nil {
			trace.bytes = len(data)
		}
		trace.phase("write")
		w.WriteHeader(status)
		written, writeErr := w.Write(data)
		if trace != nil {
			trace.writtenBytes = written
		}
		if writeErr == nil && written != len(data) {
			writeErr = io.ErrShortWrite
		}
		if writeErr != nil {
			trace.failure(status, writeErr)
		}
	}
	if r.Method != http.MethodPost || r.URL.RawQuery != "" {
		fail(http.StatusBadRequest, jsonrpc.InvalidParams("invalid_"+kind+"_read"))
		return
	}
	if auth == nil || access.FromContext(r.Context()) != auth || !auth.Allows(scope) || auth.Issuer() != a.opts.ServerURL || auth.Authority().OwnerID != a.opts.UserID || auth.Authority().MachineID != a.opts.MachineID {
		fail(http.StatusForbidden, denied())
		return
	}
	controller := http.NewResponseController(w)
	_ = controller.SetReadDeadline(time.Now().Add(15 * time.Second))
	defer controller.SetReadDeadline(time.Time{})
	var input struct {
		Method string          `json:"method"`
		Params json.RawMessage `json:"params"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&input) != nil {
		fail(http.StatusBadRequest, jsonrpc.InvalidParams("invalid_"+kind+"_read"))
		return
	}
	var extra any
	if decoder.Decode(&extra) != io.EOF {
		fail(http.StatusBadRequest, jsonrpc.InvalidParams("invalid_"+kind+"_read"))
		return
	}
	read := readers[input.Method]
	if read == nil {
		fail(http.StatusForbidden, denied())
		return
	}
	if kind == "session" {
		trace = a.sessionReadTrace(auth, input.Method, input.Params)
		defer trace.finish()
	}
	select {
	case slots <- struct{}{}:
		defer func() { <-slots }()
	default:
		fail(http.StatusTooManyRequests, jsonrpc.InvalidRequest(kind+"_read_busy"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Minute)
	defer cancel()
	trace.phase("read")
	value, err := read(ctx, input.Params)
	if err != nil {
		fail(http.StatusBadRequest, err)
		return
	}
	if ctx.Err() != nil {
		trace.failure(0, ctx.Err())
		return
	}
	trace.phase("encode")
	data, err := jsonrpc.Encode(map[string]any{"target": auth.Authority().Identity(), "result": value})
	if err != nil {
		fail(http.StatusInternalServerError, jsonrpc.Internal(kind+"_read_failed"))
		return
	}
	if trace != nil {
		trace.bytes = len(data)
	}
	if len(data) > readMaxBytes {
		fail(http.StatusRequestEntityTooLarge, jsonrpc.InvalidRequest(kind+"_read_too_large"))
		return
	}
	if ctx.Err() != nil {
		trace.failure(0, ctx.Err())
		return
	}
	deadline, _ := ctx.Deadline()
	_ = controller.SetWriteDeadline(deadline)
	stopped := make(chan struct{})
	stop := context.AfterFunc(ctx, func() { _ = controller.SetWriteDeadline(time.Now()); close(stopped) })
	defer func() {
		if !stop() {
			<-stopped
		}
		_ = controller.SetWriteDeadline(time.Time{})
	}()
	if trace != nil {
		trace.status = http.StatusOK
	}
	trace.phase("write")
	written, err := w.Write(data)
	if trace != nil {
		trace.writtenBytes = written
	}
	if err == nil && written != len(data) {
		err = io.ErrShortWrite
	}
	if err != nil {
		if ctx.Err() != nil {
			err = ctx.Err()
		}
		trace.failure(http.StatusOK, err)
	} else if trace != nil {
		trace.completed = true
	}
}
