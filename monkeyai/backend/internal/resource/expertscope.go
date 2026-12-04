package resource

import (
	"context"
	"errors"
	"net/http"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource/sqlc"
	"github.com/jackc/pgx/v5"
)

const ExpertScopeHeader = "X-MAI-Expert-Scope"

type expertScopeKey struct{}
type verifiedExpert struct{ expert, actor, token string }

func expertOwner(ctx context.Context, q Queryer, user, expert string) (string, error) {
	if !validUUID(expert) {
		return "", NotFound
	}
	item, err := DecodeObject(sqlc.New(q).ExpertScopeTarget(ctx, expert))
	if err != nil {
		return "", err
	}
	ok, err := Accessible(ctx, q, "expert", item, user)
	if err != nil {
		return "", err
	}
	if !ok {
		return "", NotFound
	}
	return item.String("owner_user_id"), nil
}

func SetExpertScope(ctx context.Context, q Queryer, user, session, expert string, revision int64, proposed string) (string, error) {
	if proposed != "" && !validUUID(proposed) {
		return "", Invalid("无效的范围编号")
	}
	if !validUUID(session) || revision < 1 {
		return "", Invalid("会话编号或配置版本无效")
	}
	if expert != "" {
		if _, err := expertOwner(ctx, q, user, expert); err != nil {
			return "", err
		}
	}
	scope, err := sqlc.New(q).PutExpertScope(ctx, sqlc.PutExpertScopeParams{Actor: user, SessionID: session, Expert: expert, Revision: revision, Proposed: proposed})
	if errors.Is(err, pgx.ErrNoRows) {
		return "", &Error{Status: http.StatusConflict, Code: "expert_scope_stale", Message: "专家选择版本已失效"}
	}
	return scope, err
}

// ScopeRequest 只在实际执行入口接纳由控制面登记的会话版本。
func ScopeRequest(r *http.Request, store *Store, user string) (*http.Request, error) {
	expert := r.URL.Query().Get("expert_id")
	token := r.Header.Get(ExpertScopeHeader)
	if expert == "" && token == "" {
		return r, nil
	}
	if !validUUID(expert) || !validUUID(token) {
		return nil, NotFound
	}
	q := store.Pool
	ok, err := sqlc.New(q).ValidExpertScope(r.Context(), sqlc.ValidExpertScopeParams{Actor: user, Expert: expert, Scope: token})
	if err != nil {
		return nil, err
	}
	if !ok {
		return nil, NotFound
	}
	_, err = expertOwner(r.Context(), q, user, expert)
	if err != nil {
		return nil, err
	}
	return r.WithContext(context.WithValue(r.Context(), expertScopeKey{}, verifiedExpert{expert, user, token})), nil
}

func ScopedExpert(ctx context.Context) string {
	s, _ := ctx.Value(expertScopeKey{}).(verifiedExpert)
	return s.expert
}

// 长耗时知识库检索在返回结果前也用当前授权，而非只相信入口快照。
func ScopedDependency(ctx context.Context, q Queryer, kind string, item Object) (bool, error) {
	s, ok := ctx.Value(expertScopeKey{}).(verifiedExpert)
	if !ok {
		return false, nil
	}
	valid, err := sqlc.New(q).ValidExpertScope(ctx, sqlc.ValidExpertScopeParams{Actor: s.actor, Expert: s.expert, Scope: s.token})
	if err != nil || !valid {
		return false, err
	}
	owner, err := expertOwner(ctx, q, s.actor, s.expert)
	if errors.Is(err, NotFound) || errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return Accessible(ctx, q, kind, item, owner)
}
