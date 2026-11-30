package setting

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/web"
)

const clientAccessKey = "client_access_policy"

// Only the client switches are exposed here, never other authentication settings.
func clientSwitches(raw json.RawMessage) (map[string]bool, error) {
	var auth map[string]json.RawMessage
	if err := json.Unmarshal(raw, &auth); err != nil {
		return nil, err
	}
	policy := make(map[string]bool, len(identity.Clients))
	for id := range identity.Clients {
		policy[id] = true
	}
	if value, ok := auth[clientAccessKey]; ok {
		var overrides map[string]*bool
		if err := json.Unmarshal(value, &overrides); err != nil {
			return nil, err
		}
		if overrides == nil {
			return nil, errors.New("客户端策略不是对象")
		}
		for id, enabled := range overrides {
			if _, known := policy[id]; known {
				if enabled == nil {
					return nil, errors.New("客户端策略值不是布尔值")
				}
				policy[id] = *enabled
			}
		}
	}
	return policy, nil
}

func (s *Service) clientAccessPolicy(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	var raw json.RawMessage
	var err error
	if r.Method == http.MethodPatch {
		var in struct {
			ClientID string `json:"client_id"`
			Enabled  *bool  `json:"enabled"`
		}
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
		dec.DisallowUnknownFields()
		if e := dec.Decode(&in); e != nil || dec.Decode(new(any)) != io.EOF || in.Enabled == nil {
			web.JSON(ctx, w, 400, map[string]any{"error": web.Body(ctx, "invalid_request", "")})
			return
		}
		if _, known := identity.Clients[in.ClientID]; !known {
			web.JSON(ctx, w, 400, map[string]any{"error": web.Body(ctx, "invalid_request", "")})
			return
		}
		writer, ok := s.store.(interface {
			PatchClientAccess(context.Context, string, bool, string) (json.RawMessage, error)
		})
		if !ok {
			_ = web.InternalResponse(ctx, w)
			return
		}
		user, _ := identity.UserFromContext(ctx)
		raw, err = writer.PatchClientAccess(ctx, in.ClientID, *in.Enabled, user.ID)
	} else {
		raw, err = s.GetValue(ctx, "authentication")
	}
	if err == nil {
		var policy map[string]bool
		policy, err = clientSwitches(raw)
		if err == nil {
			w.Header().Set("Cache-Control", "no-store")
			settingJSON(ctx, w, 200, map[string]any{"clients": policy})
			return
		}
	}
	slog.ErrorContext(ctx, "读写客户端登录策略失败", "error", err)
	_ = web.InternalResponse(ctx, w)
}
