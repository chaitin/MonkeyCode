package identity

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/audit"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/directory"
	"github.com/jackc/pgx/v5"
	"net/http"
	"strings"
)

type directoryInput struct {
	Revision int64            `json:"revision"`
	Config   directory.Config `json:"config"`
	Password string           `json:"password"`
	Sample   string           `json:"sample"`
	Replace  bool             `json:"replace"`
}

func (s *Service) ldapAdmin(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	w.Header().Set("Cache-Control", "no-store")
	actor, _ := UserFromContext(ctx)
	if actor.Role != "admin" {
		writeError(ctx, w, 403, "forbidden", "需要管理员权限")
		return
	}
	state, e := loadDirectory(ctx, s.db, "")
	if e != nil || s.ldapDir == "" {
		writeError(ctx, w, 503, "settings_unavailable", "目录配置不可用")
		return
	}
	if r.Method == "GET" {
		writeJSON(ctx, w, 200, state)
		return
	}
	var in directoryInput
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 128<<10)).Decode(&in) != nil {
		writeError(ctx, w, 400, "invalid_request", "请求格式无效")
		return
	}
	if in.Revision != state.Revision {
		writeError(ctx, w, 409, "conflict", "配置已变化，请刷新")
		return
	}
	disable := strings.HasSuffix(r.URL.Path, "/disable")
	if !disable {
		if in.Password == "" {
			if in.Replace || state.Config.URL != in.Config.URL || state.Config.CA != in.Config.CA || state.Config.BindDN != in.Config.BindDN {
				writeError(ctx, w, 400, "invalid_request", "修改服务地址、信任证书或绑定身份时必须重新输入密码")
				return
			}
			in.Password, e = directory.Open(s.ldapDir, state.secret)
			if e != nil {
				writeError(ctx, w, 400, "invalid_request", "请填写服务账号密码")
				return
			}
		}
		entry, e := in.Config.Lookup(ctx, in.Password, in.Sample, false, nil)
		if e != nil {
			writeError(ctx, w, 400, "directory_test_failed", e.Error())
			return
		}
		if strings.HasSuffix(r.URL.Path, "/test") {
			writeJSON(ctx, w, 200, entry)
			return
		}
		if !validEmail(entry.Email) {
			writeError(ctx, w, 400, "invalid_request", "样例用户缺少有效邮箱")
			return
		}
	}
	e = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		old, e := loadDirectory(ctx, tx, "FOR UPDATE")
		if e != nil {
			return e
		}
		if old.Revision != in.Revision {
			return errors.New("配置已变化，请刷新")
		}
		if !disable {
			if old.Revision > 0 && !in.Replace && (old.Config.URL != in.Config.URL || old.Config.ID != in.Config.ID) {
				return errors.New("变更服务器或身份属性需显式更换目录")
			}
			if in.Replace && old.Enabled {
				return errors.New("更换目录前请先停用旧连接")
			}
			if _, e = tx.Exec(ctx, "SELECT pg_advisory_xact_lock(741211)"); e != nil {
				return e
			}
			if e = ensureLocalAdmin(ctx, tx, ""); e != nil {
				return e
			}
			var passwordEnabled bool
			if e = tx.QueryRow(ctx, "SELECT NOT EXISTS(SELECT FROM settings WHERE key='authentication' AND value->>'password_enabled'='false')").Scan(&passwordEnabled); e != nil {
				return e
			}
			if !passwordEnabled {
				return errors.New("请先启用本地密码登录以保留应急入口")
			}
			secret, e := directory.Seal(s.ldapDir, in.Password)
			if e != nil {
				return errors.New("无法保存目录密钥")
			}
			_, e = tx.Exec(ctx, `UPDATE ldap_connection SET enabled=true,config=$1,secret=$2,revision=revision+1,id=CASE WHEN $3 THEN gen_random_uuid() ELSE id END`, in.Config, secret, in.Replace)
			if e != nil {
				return e
			}
		} else {
			if _, e = tx.Exec(ctx, "UPDATE ldap_connection SET enabled=false,revision=revision+1"); e != nil {
				return e
			}
		}
		if _, e = tx.Exec(ctx, "UPDATE user_identities SET directory_valid_until=NULL WHERE provider='ldap' AND deleted_at IS NULL"); e != nil {
			return e
		}
		if disable || in.Replace {
			rows, e := tx.Query(ctx, "SELECT id,email FROM users WHERE ldap_managed(id) ORDER BY id")
			if e != nil {
				return e
			}
			type target struct{ ID, Email string }
			users, e := pgx.CollectRows(rows, pgx.RowToStructByPos[target])
			if e != nil {
				return e
			}
			for _, u := range users {
				if e = revokeDirectoryAccess(ctx, tx, u.ID, u.Email); e != nil {
					return e
				}
			}
		}
		return audit.Write(ctx, tx, audit.Event{ActorID: actor.ID, Action: "configure_ldap", Category: "security", Params: map[string]bool{"enabled": !disable, "replace": in.Replace}})
	})
	if e != nil {
		ldapAdminError(ctx, w, e)
		return
	}
	writeJSON(ctx, w, 200, map[string]bool{"saved": true})
}
func ensureLocalAdmin(ctx context.Context, tx pgx.Tx, exclude string) error {
	var ok bool
	e := tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM users WHERE role='admin' AND status='active' AND deleted_at IS NULL AND password_hash IS NOT NULL AND NOT ldap_managed(id) AND id::text<>$1)`, exclude).Scan(&ok)
	if e != nil {
		return e
	}
	if !ok {
		return errors.New("必须保留一个启用且已设置密码的本地应急管理员")
	}
	return nil
}
func ldapAdminError(ctx context.Context, w http.ResponseWriter, e error) {
	var dbErr interface{ SQLState() string }
	if errors.As(e, &dbErr) {
		writeError(ctx, w, 409, "conflict", "目录操作冲突，请核实成员及绑定状态")
		return
	}
	writeError(ctx, w, 409, "conflict", e.Error())
}
func (s *Service) ldapBind(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	actor, _ := UserFromContext(ctx)
	if actor.Role != "admin" {
		writeError(ctx, w, 403, "forbidden", "需要管理员权限")
		return
	}
	var in struct {
		Revision                        int64
		Login, Subject, Email, MemberID string
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&in) != nil || strings.TrimSpace(in.Login) == "" {
		writeError(ctx, w, 400, "invalid_request", "请填写目录登录名")
		return
	}
	v, e := loadDirectory(ctx, s.db, "")
	if e != nil || !v.Enabled || v.Revision != in.Revision {
		writeError(ctx, w, 409, "conflict", "目录未启用或配置已变化")
		return
	}
	p, e := s.directoryEntry(ctx, v, in.Login, false, nil)
	if e != nil {
		writeError(ctx, w, 400, "directory_test_failed", e.Error())
		return
	}
	if strings.HasSuffix(r.URL.Path, "/lookup") {
		var id, name, email, role string
		if err := s.db.QueryRow(ctx, "SELECT id,name,email,role FROM users WHERE lower(email)=lower($1) AND deleted_at IS NULL", strings.TrimSpace(in.Email)).Scan(&id, &name, &email, &role); err != nil {
			writeError(ctx, w, 404, "user_not_found", "本地成员不存在")
			return
		}
		writeJSON(ctx, w, 200, map[string]any{"entry": p, "member_id": id, "member_name": name, "member_email": email, "member_role": role})
		return
	}
	if p.Subject != in.Subject || p.Subject == "" {
		writeError(ctx, w, 409, "conflict", "请重新核对目录身份")
		return
	}
	email := strings.ToLower(strings.TrimSpace(in.Email))
	e = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		state, e := loadDirectory(ctx, tx, "FOR UPDATE")
		if e != nil {
			return e
		}
		if state.Revision != v.Revision {
			return errors.New("配置已变化，请重新核对")
		}
		if _, e = tx.Exec(ctx, "SELECT pg_advisory_xact_lock(741211)"); e != nil {
			return e
		}
		var id string
		if e = tx.QueryRow(ctx, "SELECT id FROM users WHERE lower(email)=$1 AND deleted_at IS NULL FOR UPDATE", email).Scan(&id); e != nil {
			return errors.New("本地成员不存在")
		}
		if id != in.MemberID {
			return errors.New("本地成员已变化，请重新核对")
		}
		if e = ensureLocalAdmin(ctx, tx, id); e != nil {
			return e
		}
		if e = bindIdentity(ctx, tx, id, v.ID, p); e != nil {
			return e
		}
		if _, e = tx.Exec(ctx, "UPDATE users SET password_hash=NULL WHERE id=$1", id); e != nil {
			return e
		}
		if e = revokeDirectoryAccess(ctx, tx, id, email); e != nil {
			return e
		}
		return audit.Write(ctx, tx, audit.Event{ActorID: actor.ID, Action: "bind_ldap", Category: "security", TargetType: "user", TargetID: id, Params: map[string]string{"connector_id": v.ID, "external_user_id": p.Subject}})
	})
	if e != nil {
		ldapAdminError(ctx, w, e)
		return
	}
	writeJSON(ctx, w, 200, map[string]bool{"bound": true})
}
