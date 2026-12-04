package identity

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity/sqlc"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/web"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/logging"
	"github.com/jackc/pgx/v5"
)

type userContextKey struct{}
type browserSessionContextKey struct{}
type adminCredentialKey struct{}

const adminTokenHeader = "X-MK-API-TOKEN"

// 空 ID 表示浏览器会话；上下文中不保存凭证明文。
func AdminTokenID(ctx context.Context) string {
	id, _ := ctx.Value(adminCredentialKey{}).(string)
	return id
}

func UserFromContext(ctx context.Context) (User, bool) {
	user, ok := ctx.Value(userContextKey{}).(User)
	return user, ok
}

func (s *Service) BrowserUser(r *http.Request) (User, bool) {
	cookie, err := r.Cookie(sessionCookie)
	if err != nil || cookie.Value == "" {
		if err != nil && !errors.Is(err, http.ErrNoCookie) {
			slog.WarnContext(r.Context(), "操作失败", "module", "identity", "operation", "BrowserUser", "error", err)
		}
		return User{}, false
	}
	user, _, err := s.userByBrowserToken(r.Context(), tokenHash(cookie.Value))
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		logging.Event(r.Context(), slog.Default(), slog.LevelError, "identity.request.failed", "查询浏览器会话失败", "module", "identity", "operation", "BrowserUser", "error", err)
	}
	return user, err == nil
}

func (s *Service) RequireAdmin(next http.Handler) http.Handler {
	return s.requireAdmin(next, false)
}

func (s *Service) RequireAdminOrGroupSupervisor(next http.Handler) http.Handler {
	return s.requireAdmin(next, true)
}

func (s *Service) requireAdmin(next http.Handler, allowSupervisor bool) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var user User
		var tokenID string
		if values, present := r.Header[http.CanonicalHeaderKey(adminTokenHeader)]; present {
			if len(values) != 1 || !strings.HasPrefix(values[0], adminTokenPrefix) || !validChallenge(strings.TrimPrefix(values[0], adminTokenPrefix)) {
				writeError(r.Context(), w, 401, "invalid_token", "凭证无效或已过期")
				return
			}
			row, err := sqlc.New(s.db).AuthenticateAdminToken(r.Context(), tokenHash(values[0]))
			if errors.Is(err, pgx.ErrNoRows) {
				writeError(r.Context(), w, 401, "invalid_token", "凭证无效或已过期")
				return
			}
			if err != nil {
				writeError(r.Context(), w, 503, "service_unavailable", "认证服务暂不可用")
				return
			}
			user = User{ID: row.ID, Name: row.Name, Email: row.Email, AvatarURL: row.AvatarUrl, Role: row.Role, Status: row.Status, JoinedAt: row.JoinedAt, LastLoginAt: row.LastLoginAt}
			tokenID = row.TokenID
			// 不向业务处理器或其代理的上游传递后台密钥或其他人的会话。
			r = r.Clone(r.Context())
			r.Header.Del(adminTokenHeader)
			r.Header.Del("Cookie")
		} else {
			var ok bool
			if user, ok = s.BrowserUser(r); !ok {
				writeError(r.Context(), w, 401, "unauthorized", "请先登录")
				return
			}
		}
		if user.Role != "admin" {
			allowed := false
			if allowSupervisor {
				entryUser, err := s.webUser(r.Context(), user)
				if err != nil {
					logging.Event(r.Context(), slog.Default(), slog.LevelError, "identity.request.failed", "查询主管身份失败", "module", "identity", "user_id", user.ID, "error", err)
					writeError(r.Context(), w, http.StatusInternalServerError, "server_error", "读取会话失败")
					return
				}
				allowed = entryUser.Role == "group_admin"
			}
			if !allowed {
				writeError(r.Context(), w, http.StatusForbidden, "forbidden", "需要管理员权限")
				return
			}
		}
		logging.Bind(r.Context(), slog.String("user_id", user.ID))
		ctx := context.WithValue(r.Context(), userContextKey{}, user)
		next.ServeHTTP(w, r.WithContext(context.WithValue(ctx, adminCredentialKey{}, tokenID)))
	})
}

func (s *Service) RequireBrowser(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user, ok := s.BrowserUser(r)
		if !ok {
			writeError(r.Context(), w, http.StatusUnauthorized, "unauthorized", "请先登录")
			return
		}
		logging.Bind(r.Context(), slog.String("user_id", user.ID))
		cookie, _ := r.Cookie(sessionCookie)
		ctx := context.WithValue(r.Context(), userContextKey{}, user)
		ctx = context.WithValue(ctx, browserSessionContextKey{}, tokenHash(cookie.Value))
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func (s *Service) RequireAgent(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		authorization := strings.TrimSpace(r.Header.Get("Authorization"))
		if len(authorization) < 8 || !strings.EqualFold(authorization[:7], "Bearer ") {
			writeError(r.Context(), w, http.StatusUnauthorized, "invalid_token", "缺少 Bearer access token")
			return
		}
		reference := tokenHash(strings.TrimSpace(authorization[7:]))
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		startedAt := time.Now()
		row, err := sqlc.New(s.db).GetTokenUser(ctx, reference)
		duration := time.Since(startedAt)
		cancel()
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(r.Context(), w, http.StatusUnauthorized, "invalid_token", "access token 无效或已过期")
			return
		}
		if err != nil {
			stats := s.db.Stat()
			logging.Event(r.Context(), slog.Default(), slog.LevelError, "identity.request.failed", "Agent 认证查询失败", "module", "identity", "operation", "RequireAgent", "request_id", logging.RequestID(r.Context()), "method", r.Method, "path", r.URL.Path, "duration", duration, "error", err, "db_pool_acquired_conns", stats.AcquiredConns(), "db_pool_idle_conns", stats.IdleConns(), "db_pool_total_conns", stats.TotalConns(), "db_pool_max_conns", stats.MaxConns(), "db_pool_empty_acquire_count", stats.EmptyAcquireCount(), "db_pool_canceled_acquire_count", stats.CanceledAcquireCount())
			writeError(r.Context(), w, http.StatusServiceUnavailable, "service_unavailable", "认证服务暂不可用")
			return
		}
		user := User{ID: row.ID, Name: row.Name, Email: row.Email, AvatarURL: row.AvatarUrl, Role: row.Role, Status: row.Status, JoinedAt: row.JoinedAt, LastLoginAt: row.LastLoginAt}
		if err := s.directoryAccess(r.Context(), row.ID, ""); err != nil {
			writeError(r.Context(), w, 401, "invalid_token", "账号不可用")
			return
		}
		logging.Bind(r.Context(), slog.String("user_id", row.ID))
		ctx = context.WithValue(r.Context(), userContextKey{}, user)
		ctx = context.WithValue(ctx, credentialKey{}, AccessCredential{UserID: row.ID, Reference: reference, ExpiresAt: row.AccessExpiresAt})
		p := Principal{UserID: row.ID, ClientID: row.ClientID, GrantID: row.GrantID, Scopes: row.Scopes,
			Audience: row.Audience, Purpose: row.Purpose, RevocationVersion: row.RevocationVersion}
		if row.MachineID != nil {
			p.MachineID = *row.MachineID
		}
		if row.KeyID != nil {
			p.KeyID = *row.KeyID
		}
		if p.Purpose == "runtime" {
			machine := p.MachineID
			if machine == "" && row.RequestedMachineID != nil {
				machine = *row.RequestedMachineID
			}
			allowed, err := s.runtimeAllowed(ctx, nil, p.UserID, machine)
			if err != nil {
				writeError(r.Context(), w, 503, "service_unavailable", "环境状态暂不可用")
				return
			}
			if !allowed {
				writeError(r.Context(), w, 503, "authorization_state_unavailable", "云环境当前不可访问")
				return
			}
		}
		ctx = context.WithValue(ctx, principalKey{}, p)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

const AccountResources = "account:ai-resources"

// 运行端权限由路由用途决定，不继承交互式客户端的控制权限。
func runtimePolicy(allow func(Principal) bool) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			p, ok := PrincipalFromContext(r.Context())
			if !ok || p.Purpose == "runtime" && !allow(p) {
				writeError(r.Context(), w, 403, "permission_denied", "授权不包含所需权限")
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

var RequireInteractive = runtimePolicy(func(Principal) bool { return false })
var RequireAccountResources = runtimePolicy(Principal.IsRuntime)
var RequireGatewayKeys = runtimePolicy(Principal.CanIssueRuntimeKey)

func writeJSON(ctx context.Context, w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(value); err != nil {
		if ctx.Err() == nil {
			logging.Diagnostic(ctx, slog.Default(), slog.LevelWarn, "http.response.failed", err, slog.Int("status", status))
		}
	}
}

func writeError(ctx context.Context, w http.ResponseWriter, status int, code, message string) {
	if status < 500 {
		logging.Expected(ctx)
	}
	writeJSON(ctx, w, status, map[string]any{
		"error": web.Body(ctx, code, message),
	})
}
