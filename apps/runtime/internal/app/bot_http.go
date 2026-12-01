// Local, opt-in MCP surface for a trusted account-bound Bot host, never injected into agents.
package app

import (
	"context"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"github.com/chaitin/MonkeyAI/runtime/internal/operation"
	"io"
	"net/http"
	"strings"
)

func (a *App) BotHandler(hostToken string) http.Handler {
	key := a.opts.BotToken
	decoded, e := base64.RawURLEncoding.DecodeString(key)
	if e != nil || len(decoded) != 32 || key == hostToken || a.opts.UserID == "" {
		return nil
	}
	epoch := a.logoutEpoch.Load()
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if len(r.Header.Values("Origin")) != 0 || r.URL.RawQuery != "" || a.logoutEpoch.Load() != epoch || subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+key)) != 1 {
			http.Error(w, "forbidden", 403)
			return
		}
		if r.Method != "POST" {
			w.WriteHeader(405)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		var q struct {
			JSONRPC, Method string
			ID              json.RawMessage
			Params          json.RawMessage
		}
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
		if dec.Decode(&q) != nil || dec.Decode(new(any)) != io.EOF || q.JSONRPC != "2.0" {
			http.Error(w, "invalid_request", 400)
			return
		}
		if len(q.ID) == 0 {
			if strings.HasPrefix(q.Method, "notifications/") {
				w.WriteHeader(202)
			} else {
				w.WriteHeader(400)
			}
			return
		}
		res := map[string]any{"jsonrpc": "2.0", "id": q.ID}
		fail := func(c int, s string) { res["error"] = map[string]any{"code": c, "message": s} }
		switch q.Method {
		case "initialize":
			res["result"] = map[string]any{"protocolVersion": "2025-03-26", "capabilities": map[string]any{"tools": map[string]any{}}, "serverInfo": map[string]string{"name": "desktop_client", "version": "1"}}
		case "ping":
			res["result"] = map[string]any{}
		case "tools/list":
			ls := []any{}
			for _, t := range botTools {
				ls = append(ls, t.schema())
			}
			res["result"] = map[string]any{"tools": ls}
		case "tools/call":
			var call struct {
				Name      string
				Arguments params
				Meta      struct {
					RequestID string `json:"request_id"`
				} `json:"_meta"`
			}
			if json.Unmarshal(q.Params, &call) != nil {
				fail(-32602, "invalid_params")
				break
			}
			found := false
			for _, t := range botTools {
				if t.name != call.Name {
					continue
				}
				found = true
				p := call.Arguments
				err := t.validate(p)
				var value any
				if err == nil && t.write {
					if _, e := operation.NormalizeID(call.Meta.RequestID); e != nil {
						err = e
					} else {
						p["request_id"] = call.Meta.RequestID
					}
				}
				if err == nil {
					value, err = a.botCall(r.Context(), epoch, t, p)
				}
				b, _ := json.Marshal(value)
				msg := string(b)
				if err != nil {
					msg = err.Error()
				}
				res["result"] = map[string]any{"isError": err != nil, "content": []any{map[string]string{"type": "text", "text": msg}}}
				break
			}
			if !found {
				fail(-32602, "unknown_tool")
			}
		default:
			fail(-32601, "method_not_found")
		}
		json.NewEncoder(w).Encode(res)
	})
}
func (a *App) botCall(ctx context.Context, epoch uint64, t botTool, p params) (any, error) {
	if a.isClosing() || a.store == nil {
		return nil, denied()
	}
	if !t.write {
		return a.botRead(t.name, p)
	}
	id, _ := p["request_id"].(string)
	target, err := a.operationTarget(ctx)
	if err != nil {
		return nil, err
	}
	if a.operations == nil {
		return nil, denied()
	}
	digest, err := operation.Digest(p)
	if err != nil {
		return nil, err
	}
	return a.operations.Execute(ctx, operation.Request{OperationID: id, Method: "bot/" + t.name, Target: target, Digest: digest}, func(ctx context.Context, at *operation.Attempt) (any, error) {
		if a.logoutEpoch.Load() != epoch || a.isClosing() {
			return nil, denied()
		}
		return a.botWrite(ctx, t.name, p, at, target)
	})
}
