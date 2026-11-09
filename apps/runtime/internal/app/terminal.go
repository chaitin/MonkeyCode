// [INPUT]: 依赖会话存储、终端管理器、已校验传输能力与访问上下文。
// [OUTPUT]: 装配终端 ACP、能力声明和独立数据入口，绑定目标账号与执行实例。
// [POS]: 终端业务接线；进程生命周期归 App，不归连接或会话引擎。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/httpserver"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	"github.com/chaitin/MonkeyAI/runtime/internal/terminal"
	"github.com/chaitin/MonkeyAI/runtime/internal/terminal/vt"
)

func (a *App) setupTerminals() error {
	executable, err := os.Executable()
	if err != nil {
		return err
	}
	a.terminals, err = terminal.New(terminal.Options{ResourceDirectory: filepath.Join(filepath.Dir(executable), "winpty"), Log: a.log, Lookup: func(id string) (terminal.Session, error) {
		if !session.ValidateQueueID(id) {
			return terminal.Session{}, &terminal.Error{Code: "terminal_not_found"}
		}
		stored, err := a.store.Get(id)
		if err != nil || stored == nil {
			return terminal.Session{}, &terminal.Error{Code: "terminal_not_found"}
		}
		title := ""
		if stored.Title != nil {
			title = *stored.Title
		}
		return terminal.Session{ID: id, Cwd: stored.Cwd, Title: title}, nil
	}})
	return err
}

func (a *App) EnableTerminalHTTP() { a.mu.Lock(); a.terminalHTTPReady = true; a.mu.Unlock() }

func (a *App) terminalCapabilities(ctx context.Context) map[string]any {
	if a.terminals == nil || !a.terminals.Available() {
		return nil
	}
	if auth := access.FromContext(ctx); auth != nil {
		if !auth.Allows(access.SessionControl) || !httpserver.FeaturesFromContext(ctx).Terminal {
			return nil
		}
	} else {
		a.mu.Lock()
		ready := a.terminalHTTPReady
		a.mu.Unlock()
		if !ready {
			return nil
		}
	}
	return map[string]any{"version": terminal.Version, "multiplePerSession": true, "profile": vt.Profile, "runtimeInstanceId": a.terminals.InstanceID(), "maxTerminals": terminal.MaxTerminals, "maxAttachmentsPerTerminal": terminal.MaxPerTerminal, "maxInputBytes": terminal.MaxInputBytes}
}

func terminalError(err error) error {
	if err == nil {
		return nil
	}
	var coded *terminal.Error
	if errors.As(err, &coded) {
		data := map[string]any{"reason": coded.Code}
		if coded.Reason != "" {
			data["terminalReason"] = coded.Reason
		}
		if coded.Resource != "" {
			data["resource"] = coded.Resource
		}
		return jsonrpc.InvalidParamsData(data)
	}
	return jsonrpc.InvalidRequest("terminal_unavailable")
}

func (a *App) registerTerminals() {
	for _, method := range []string{"get", "list", "open", "close"} {
		a.withParams("_monkeyai/terminal/"+method, func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
			if a.isClosing() || a.clients.IsCapability(conn) || a.terminalCapabilities(ctx) == nil {
				return nil, jsonrpc.InvalidRequest("terminal_unavailable")
			}
			switch method {
			case "get":
				data, _ := json.Marshal(p)
				var request struct {
					SessionID string `json:"sessionId"`
					Slot      uint32 `json:"slot"`
				}
				if json.Unmarshal(data, &request) != nil {
					return nil, jsonrpc.InvalidParams("invalid_terminal_attachment")
				}
				state, err := a.terminals.Get(request.SessionID, request.Slot)
				return state, terminalError(err)
			case "list":
				return a.terminals.List(), nil
			case "open":
				data, _ := json.Marshal(p)
				var request terminal.OpenRequest
				if json.Unmarshal(data, &request) != nil {
					return nil, jsonrpc.InvalidParams("invalid_terminal_attachment")
				}
				state, err := a.terminals.Open(request)
				return state, terminalError(err)
			default:
				data, _ := json.Marshal(p)
				var identity terminal.Identity
				if json.Unmarshal(data, &identity) != nil {
					return nil, jsonrpc.InvalidParams("invalid_terminal_attachment")
				}
				state, err := a.terminals.Close(identity)
				return state, terminalError(err)
			}
		})
	}
}

func (a *App) LocalTerminalHTTP(w http.ResponseWriter, r *http.Request) { a.terminalHTTP(w, r, nil) }
func (a *App) terminalHTTP(w http.ResponseWriter, r *http.Request, auth *access.Context) {
	if a.isClosing() || a.terminalCapabilities(r.Context()) == nil {
		http.Error(w, "terminal_unavailable", http.StatusServiceUnavailable)
		return
	}
	peer := terminal.Peer{Subject: "local-owner", Name: "Desktop", Allowed: func() bool { return !a.isClosing() }}
	if auth != nil {
		claims := auth.Authority()
		if access.FromContext(r.Context()) != auth || claims.OwnerID != a.opts.UserID || claims.MachineID != a.opts.MachineID || auth.Issuer() != a.opts.ServerURL {
			http.Error(w, "permission_denied", http.StatusForbidden)
			return
		}
		peer.Subject = claims.OwnerID
		peer.Allowed = func() bool { return !a.isClosing() && auth.Allows(access.SessionControl) }
	}
	a.terminals.ServeHTTP(w, r, peer)
}
