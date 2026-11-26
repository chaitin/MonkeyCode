// [INPUT]: 依赖执行账号的本机偏好、引擎请求日志协议和 ACP 参数表。
// [OUTPUT]: 注册本机运行状态、重启和请求日志开关，恢复已保存的诊断设置，按当前账号的开关返回指定会话的日志路径。
// [POS]: 本机诊断入口，切换与启动恢复串行，账号偏好覆盖引擎调试模式的初始开关。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"errors"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
)

type requestLoggingStatus struct {
	Enabled bool   `json:"enabled"`
	Error   string `json:"error,omitempty"`
}

func (a *App) registerRuntimeDiagnostics() {
	a.withParams("_monkeyai/runtime/status", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		var serverURL any
		if a.configSync != nil {
			serverURL = a.configSync.ServerURL()
		}
		return map[string]any{
			"serverUrl":      serverURL,
			"engine":         a.engine.Info(),
			"requestLogging": a.requestLoggingStatus(),
			"engineBin":      a.engine.Bin,
			"engineDir":      engine.EngineDir(a.opts.ProfileDir),
			"profileDir":     a.opts.ProfileDir,
			"sessions":       a.sessions.Status(),
		}, nil
	})
	a.withParams("_monkeyai/runtime/restart", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if err := a.restartEngine(ctx); err != nil {
			return nil, err
		}
		return map[string]any{}, nil
	})
	a.withParams("_monkeyai/runtime/request-logging/get", func(_ context.Context, _ *jsonrpc.Conn, p params) (any, error) {
		id, requested := p["sessionId"].(string)
		if requested && !diagnosticSessionID.MatchString(id) {
			return nil, jsonrpc.InvalidParams("invalid_sessionId")
		}
		status := a.requestLoggingStatus()
		var path string
		if requested && status.Enabled && status.Error == "" {
			var err error
			path, err = a.engine.RequestLogPath(id)
			if err != nil {
				return nil, err
			}
		}
		return struct {
			requestLoggingStatus
			Path string `json:"path,omitempty"`
		}{status, path}, nil
	})
	a.withParams("_monkeyai/runtime/request-logging/set", func(ctx context.Context, _ *jsonrpc.Conn, p params) (any, error) {
		enabled := p["enabled"].(bool)
		if err := a.setRequestLogging(ctx, enabled); err != nil {
			return nil, err
		}
		return requestLoggingStatus{Enabled: enabled}, nil
	})
}

func (a *App) requestLoggingStatus() requestLoggingStatus {
	a.requestLoggingMu.Lock()
	defer a.requestLoggingMu.Unlock()
	enabled, err := a.local.RequestLogging()
	if err != nil {
		return requestLoggingStatus{Error: err.Error()}
	}
	return requestLoggingStatus{Enabled: enabled, Error: a.requestLoggingError}
}

func (a *App) setRequestLogging(ctx context.Context, enabled bool) error {
	a.requestLoggingMu.Lock()
	defer a.requestLoggingMu.Unlock()
	previous, err := a.local.RequestLogging()
	if err != nil {
		return err
	}
	if err = a.engine.SetRequestLogging(ctx, enabled); err == nil {
		err = a.local.SetRequestLogging(enabled)
	}
	if err != nil {
		// 回执可能在引擎生效后丢失，使用独立超时恢复已保存的选择。
		rollback := a.engine.SetRequestLogging(context.Background(), previous)
		if rollback != nil {
			a.requestLoggingError = rollback.Error()
		} else {
			a.requestLoggingError = ""
		}
		return errors.Join(err, rollback)
	}
	a.requestLoggingError = ""
	return nil
}

func (a *App) restoreRequestLogging(ctx context.Context) {
	a.requestLoggingMu.Lock()
	defer a.requestLoggingMu.Unlock()
	a.requestLoggingError = ""
	enabled, err := a.local.RequestLogging()
	// 引擎的 --debug 默认开启记录。每次启动都应用账号开关，偏好读取失败时关闭记录。
	err = errors.Join(err, a.engine.SetRequestLogging(context.WithoutCancel(ctx), enabled))
	if err != nil {
		a.requestLoggingError = err.Error()
		a.log("恢复模型请求日志设置失败: " + err.Error())
	}
}
