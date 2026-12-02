package identity

import (
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/audit"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity/sqlc"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

const adminTokenPrefix = "mk_admin_"

var tokenZone = time.FixedZone("Asia/Shanghai", 8*60*60)
var errTokenInput = errors.New("invalid admin token input")

type adminTokenInfo struct {
	ID          string    `json:"id"`
	Name        string    `json:"name"`
	CreatedBy   string    `json:"created_by"`
	CreatorName string    `json:"creator_name"`
	ExpiresAt   time.Time `json:"expires_at"`
	Disabled    bool      `json:"disabled"`
}

type issuedAdminToken struct {
	Token  adminTokenInfo `json:"token"`
	Secret string         `json:"secret"`
}

func tokenExpiry(date string, base time.Time) (time.Time, error) {
	base = base.In(tokenZone)
	day, err := time.ParseInLocation(time.DateOnly, date, tokenZone)
	if err != nil || date <= base.Format(time.DateOnly) || date > base.AddDate(0, 0, 365).Format(time.DateOnly) {
		return time.Time{}, errTokenInput
	}
	// 最后一个可选日期也不能突破从基准时刻起算的 365 天上限。
	end := day.AddDate(0, 0, 1).Add(-time.Microsecond)
	if limit := base.AddDate(0, 0, 365); end.After(limit) {
		end = limit
	}
	return end.UTC(), nil
}

func (s *Service) RegisterAdminTokens(router chi.Router) {
	crossOrigin := http.NewCrossOriginProtection()
	router.Route("/admin-tokens", func(r chi.Router) {
		r.Use(func(next http.Handler) http.Handler {
			return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Cache-Control", "no-store")
				user, ok := UserFromContext(r.Context())
				id, authenticated := r.Context().Value(adminCredentialKey{}).(string)
				if !ok || !authenticated || id != "" || user.Role != "admin" {
					writeError(r.Context(), w, 403, "forbidden", "需要管理员浏览器会话")
					return
				}
				if crossOrigin.Check(r) != nil {
					writeError(r.Context(), w, 403, "forbidden", "不允许跨站请求")
					return
				}
				next.ServeHTTP(w, r)
			})
		})
		r.Get("/", s.listAdminTokens)
		r.Post("/", s.changeAdminToken("create"))
		r.Patch("/{id}/expiry", s.changeAdminToken("renew"))
		r.Post("/{id}/rotate", s.changeAdminToken("rotate"))
		r.Patch("/{id}/status", s.changeAdminToken("status"))
		r.Delete("/{id}", s.changeAdminToken("delete"))
	})
}

func (s *Service) listAdminTokens(w http.ResponseWriter, r *http.Request) {
	rows, err := sqlc.New(s.db).ListAdminTokens(r.Context())
	if err != nil {
		writeError(r.Context(), w, 500, "server_error", "读取凭证失败")
		return
	}
	items := make([]adminTokenInfo, 0, len(rows))
	for _, row := range rows {
		items = append(items, adminTokenInfo(row))
	}
	writeJSON(r.Context(), w, 200, map[string]any{"items": items})
}

func decodeTokenInput(w http.ResponseWriter, r *http.Request, v any) bool {
	media, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if media != "application/json" {
		return false
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	dec.DisallowUnknownFields()
	return dec.Decode(v) == nil && dec.Decode(new(any)) == io.EOF
}

func (s *Service) changeAdminToken(operation string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		actor, _ := UserFromContext(ctx)
		action := operation
		var id pgtype.UUID
		if action != "create" {
			if err := id.Scan(chi.URLParam(r, "id")); err != nil || !id.Valid {
				writeError(ctx, w, 400, "invalid_request", "无效的凭证 ID")
				return
			}
		}
		var name, date string
		var disabled bool
		switch action {
		case "create":
			var input struct {
				Name      string `json:"name"`
				ExpiresOn string `json:"expires_on"`
			}
			if !decodeTokenInput(w, r, &input) {
				writeError(ctx, w, 400, "invalid_request", "请求格式无效")
				return
			}
			name, date = strings.TrimSpace(input.Name), input.ExpiresOn
			if name == "" || utf8.RuneCountInString(name) > 80 || strings.ContainsRune(name, 0) {
				writeError(ctx, w, 400, "invalid_request", "名称无效")
				return
			}
		case "renew":
			var input struct {
				ExpiresOn string `json:"expires_on"`
			}
			if !decodeTokenInput(w, r, &input) {
				writeError(ctx, w, 400, "invalid_request", "请求格式无效")
				return
			}
			date = input.ExpiresOn
		case "status":
			var input struct {
				Disabled *bool `json:"disabled"`
			}
			if !decodeTokenInput(w, r, &input) || input.Disabled == nil {
				writeError(ctx, w, 400, "invalid_request", "请求格式无效")
				return
			}
			disabled = *input.Disabled
			action = "enable"
			if disabled {
				action = "disable"
			}
		}
		var item adminTokenInfo
		var secret string
		err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
			q := sqlc.New(tx)
			base := s.now()
			if action == "create" {
				item = adminTokenInfo{Name: name, CreatedBy: actor.ID, CreatorName: actor.Name}
			} else {
				row, err := q.LockAdminToken(ctx, id.String())
				if err != nil {
					return err
				}
				item = adminTokenInfo(row)
				base = s.now()
				if item.ExpiresAt.After(base) {
					base = item.ExpiresAt
				}
			}
			if action == "create" || action == "renew" {
				at, err := tokenExpiry(date, base)
				if err != nil {
					return err
				}
				item.ExpiresAt = at
			}
			if action == "create" || action == "rotate" {
				value, err := randomToken(32)
				if err != nil {
					return err
				}
				secret = adminTokenPrefix + value
			}
			var err error
			switch action {
			case "create":
				item.ID, err = q.CreateAdminToken(ctx, sqlc.CreateAdminTokenParams{Name: item.Name, CreatedBy: actor.ID, SecretHash: tokenHash(secret), ExpiresAt: item.ExpiresAt})
			case "renew":
				err = q.RenewAdminToken(ctx, sqlc.RenewAdminTokenParams{ID: item.ID, ExpiresAt: item.ExpiresAt})
			case "rotate":
				err = q.RotateAdminToken(ctx, sqlc.RotateAdminTokenParams{ID: item.ID, SecretHash: tokenHash(secret)})
			case "disable", "enable":
				item.Disabled = disabled
				err = q.SetAdminTokenDisabled(ctx, sqlc.SetAdminTokenDisabledParams{ID: item.ID, Disabled: disabled})
			case "delete":
				err = q.DeleteAdminToken(ctx, item.ID)
			}
			if err != nil {
				return err
			}
			return audit.Write(ctx, tx, audit.Event{ActorID: actor.ID, Category: "security", TargetType: "admin_api_token", TargetID: item.ID, Action: action, Params: map[string]any{"owner_user_id": item.CreatedBy}})
		})
		switch {
		case errors.Is(err, pgx.ErrNoRows):
			writeError(ctx, w, 404, "not_found", "凭证不存在")
		case errors.Is(err, errTokenInput):
			writeError(ctx, w, 400, "invalid_request", "截止日期超出范围")
		case err != nil:
			writeError(ctx, w, 500, "server_error", "更新凭证失败")
		case action == "create":
			writeJSON(ctx, w, 201, issuedAdminToken{item, secret})
		case action == "rotate":
			writeJSON(ctx, w, 200, issuedAdminToken{item, secret})
		case action == "delete":
			w.WriteHeader(http.StatusNoContent)
		default:
			writeJSON(ctx, w, 200, item)
		}
	}
}
