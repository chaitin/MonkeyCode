package resource

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/memberpolicy"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource/sqlc"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"net/http"
	"net/url"
	"time"
)

type Approval struct {
	ID          string     `json:"id"`
	RequesterID string     `json:"requester_id"`
	Requester   string     `json:"requester"`
	Action      string     `json:"action"`
	Kind        string     `json:"resource_type"`
	ResourceID  string     `json:"resource_id"`
	Summary     Object     `json:"summary"`
	Status      string     `json:"status"`
	Reason      string     `json:"reason"`
	Time        time.Time  `json:"created_at"`
	ReviewerID  *string    `json:"reviewer_id"`
	Waiting     bool       `json:"waiting_for_content"`
	DecidedAt   *time.Time `json:"decided_at"`
}
type Publish func(context.Context, pgx.Tx, Approval, Object) error

func readApproval(b []byte, err error) (a Approval, e error) {
	if err != nil {
		return a, err
	}
	err = json.Unmarshal(b, &a)
	return a, err
}

var policyDenied = &Error{Status: 403, Code: "member_resource_denied", Message: "安全策略禁止此资源操作"}

func effectiveMemberPolicy(ctx context.Context, q Queryer, actor string) (memberpolicy.Policy, error) {
	v, err := sqlc.New(q).ReviewPolicy(ctx, actor)
	if err != nil {
		return nil, err
	}
	return memberpolicy.Effective(v.Role, v.Policy)
}

func MemberMode(ctx context.Context, q Queryer, actor, kind, action string) (string, error) {
	p, err := effectiveMemberPolicy(ctx, q, actor)
	if err != nil {
		return "", err
	}
	modes, ok := p[kind]
	if !ok {
		return "", Invalid("无效资源类型")
	}
	mode := modes.Write
	if action == "share" {
		mode = modes.Share
	}
	if mode == "deny" {
		return mode, policyDenied
	}
	return mode, nil
}
func receipt(id, req string, hasEffectiveContent bool) Object {
	return Object{"id": id, "resource_id": id, "approval_id": req, "review_status": "pending", "has_effective_content": hasEffectiveContent, "waiting_for_content": false}
}
func Pending(o Object) bool { return o.String("review_status") == "pending" }

// All member approval mutations take this lock before any resource, draft or request row.
func LockReviewOwner(ctx context.Context, tx pgx.Tx, actor string) error {
	return sqlc.New(tx).LockReviewOwner(ctx, actor)
}

type ContentSave struct {
	ID             string
	Create, Review bool
	Draft          Object
}

func BeginContentSave(ctx context.Context, tx pgx.Tx, actor, kind, id string) (s ContentSave, err error) {
	if err = LockReviewOwner(ctx, tx, actor); err != nil {
		return
	}
	mode, err := MemberMode(ctx, tx, actor, kind, "write")
	if err != nil {
		return
	}
	s.Review = mode == "approval"
	s.ID = id
	if id == "" {
		s.ID = ID()
		s.Create = true
		return
	}
	var action string
	s.Draft, action, err = OwnerDraft(ctx, tx, kind, id, actor)
	s.Create = action == "create"
	return
}
func draftAction(ctx context.Context, q Queryer, kind, id, actor string) (string, error) {
	a, err := sqlc.New(q).DraftAction(ctx, sqlc.DraftActionParams{ResourceType: kind, ResourceID: id, OwnerID: actor})
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	return a, err
}
func OwnerDraft(ctx context.Context, tx pgx.Tx, kind, id, actor string) (Object, string, error) {
	r, e := sqlc.New(tx).OwnerDraft(ctx, sqlc.OwnerDraftParams{ResourceType: kind, ResourceID: id, OwnerID: actor})
	if errors.Is(e, pgx.ErrNoRows) {
		return nil, "", nil
	}
	if e != nil {
		return nil, "", e
	}
	var o Object
	e = json.Unmarshal(r.Payload, &o)
	return o, r.Action, e
}
func queueRequest(ctx context.Context, tx pgx.Tx, actor, kind, id, action string, summary Object) (string, error) {
	b, err := json.Marshal(summary)
	if err != nil {
		return "", err
	}
	return sqlc.New(tx).QueueRequest(ctx, sqlc.QueueRequestParams{RequesterID: actor, ResourceType: kind, ResourceID: id, Action: action, Summary: b})
}
func QueueDraft(ctx context.Context, tx pgx.Tx, actor, kind, id, action string, summary, payload Object) (Object, error) {
	b, err := json.Marshal(summary)
	if err != nil {
		return nil, err
	}
	req, err := sqlc.New(tx).RefreshRequest(ctx, sqlc.RefreshRequestParams{Summary: b, ResourceType: kind, ResourceID: id, OwnerID: actor})
	if errors.Is(err, pgx.ErrNoRows) {
		req, err = queueRequest(ctx, tx, actor, kind, id, action, summary)
	}
	if err != nil {
		return nil, err
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	err = sqlc.New(tx).PutDraft(ctx, sqlc.PutDraftParams{ResourceType: kind, ResourceID: id, OwnerID: actor, ApprovalID: req, Payload: body})
	return receipt(id, req, action != "create"), err
}
func ClearDraft(ctx context.Context, tx pgx.Tx, actor, kind, id string) error {
	return clearDraft(ctx, tx, actor, kind, id, "已由正式内容替代")
}
func clearDraft(ctx context.Context, tx pgx.Tx, actor, kind, id, reason string) error {
	return sqlc.New(tx).ClearDraft(ctx, sqlc.ClearDraftParams{ResourceType: kind, ResourceID: id, OwnerID: actor, Reason: reason})
}
func (s *Store) Decide(ctx context.Context, admin, id, status, reason string, publish map[string]Publish) (Approval, error) {
	if !validUUID(id) || (status != "approved" && status != "rejected") || len(reason) > 2000 {
		return Approval{}, Invalid("审核决定无效")
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return Approval{}, err
	}
	defer tx.Rollback(ctx)
	allowed, err := sqlc.New(tx).ReviewIsAdmin(ctx, admin)
	if err != nil {
		return Approval{}, err
	}
	if !allowed {
		return Approval{}, policyDenied
	}
	q := sqlc.New(tx)
	owner, err := q.ApprovalOwner(ctx, id)
	if errors.Is(err, pgx.ErrNoRows) {
		return Approval{}, NotFound
	}
	if err != nil {
		return Approval{}, err
	}
	if err = LockReviewOwner(ctx, tx, owner); err != nil {
		return Approval{}, err
	}
	if _, err = q.LockApproval(ctx, id); err != nil {
		return Approval{}, err
	}
	a, err := readApproval(q.ReadApproval(ctx, sqlc.ReadApprovalParams{ID: id}))
	if err != nil {
		return a, err
	}
	if a.Status != "pending" {
		return a, &Error{Status: 409, Code: "approval_decided", Message: "申请已经处理"}
	}
	if status == "approved" {
		var payload Object
		kind := a.Kind
		if a.Action == "share" || a.Action == "permissions" {
			kind = a.Action
		} else {
			var b []byte
			b, err = sqlc.New(tx).DraftPayload(ctx, sqlc.DraftPayloadParams{ApprovalID: id, OwnerID: a.RequesterID})
			if err == nil {
				err = json.Unmarshal(b, &payload)
			}
			if err != nil {
				return a, err
			}
			if _, err = MemberMode(ctx, tx, a.RequesterID, a.Kind, "write"); err != nil {
				return a, err
			}
		}
		fn := publish[kind]
		if fn == nil {
			return a, Invalid("此操作不支持审核发布")
		}
		if err = fn(ctx, tx, a, payload); err != nil {
			return a, err
		}
		if payload != nil {
			if err = sqlc.New(tx).DropDraft(ctx, id); err != nil {
				return a, err
			}
		}
	}
	if err = sqlc.New(tx).DecideApproval(ctx, sqlc.DecideApprovalParams{ID: id, Status: status, Reviewer: admin, Reason: reason}); err != nil {
		return a, err
	}
	a, err = readApproval(sqlc.New(tx).ReadApproval(ctx, sqlc.ReadApprovalParams{ID: id}))
	if err != nil {
		return a, err
	}
	return a, tx.Commit(ctx)
}
func (s *Store) getMemberPolicy(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	w.Header().Set("Cache-Control", "private, no-store")
	u, ok := identity.UserFromContext(ctx)
	if !ok {
		Fail(ctx, w, &Error{Status: http.StatusUnauthorized, Code: "invalid_token", Message: "缺少有效的访问凭据"})
		return
	}
	p, err := effectiveMemberPolicy(ctx, s.Pool, u.ID)
	if errors.Is(err, pgx.ErrNoRows) {
		Fail(ctx, w, &Error{Status: http.StatusUnauthorized, Code: "invalid_token", Message: "访问凭据无效"})
		return
	}
	if err != nil {
		Fail(ctx, w, err)
		return
	}
	JSON(ctx, w, http.StatusOK, Object{"value": p})
}

func (s *Store) RegisterReviews(admin, account chi.Router, publish map[string]Publish) {
	s.registerInventory(account)
	account.Get("/settings/"+memberpolicy.Key, s.getMemberPolicy)
	list := func(mine, drafts bool) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			p, n, err := TablePageParams(r)
			if err != nil {
				Fail(r.Context(), w, err)
				return
			}
			query := r.URL.Query()
			owner := ""
			if mine {
				u, _ := identity.UserFromContext(r.Context())
				owner = u.ID
			}
			b, err := sqlc.New(s.Pool).ListApprovals(r.Context(), sqlc.ListApprovalsParams{Owner: owner, State: query.Get("status"), Requester: query.Get("requester"), Kind: query.Get("resource_type"), Operation: query.Get("action"), Drafts: drafts, PageSize: int32(n), PageOffset: int32((p - 1) * n)})
			if err != nil {
				Fail(r.Context(), w, err)
				return
			}
			JSON(r.Context(), w, 200, json.RawMessage(b))
		}
	}
	admin.Get("/approvals", list(false, false))
	account.Get("/approvals", list(true, false))
	account.Get("/resources/drafts", list(true, true))
	for _, route := range []struct {
		router chi.Router
		mine   bool
	}{{admin, false}, {account, true}} {
		route.router.Get("/approvals/{id}", func(w http.ResponseWriter, r *http.Request) {
			u, _ := identity.UserFromContext(r.Context())
			id := chi.URLParam(r, "id")
			if !validUUID(id) {
				Fail(r.Context(), w, NotFound)
				return
			}
			owner := ""
			if route.mine {
				owner = u.ID
			}
			a, err := readApproval(sqlc.New(s.Pool).ReadApproval(r.Context(), sqlc.ReadApprovalParams{ID: id, Owner: owner}))
			if errors.Is(err, pgx.ErrNoRows) {
				err = NotFound
			}
			if err != nil {
				Fail(r.Context(), w, err)
				return
			}
			JSON(r.Context(), w, 200, a)
		})
	}
	admin.Post("/approvals/{id}/decision", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			Status string
			Reason string
		}
		if e := Decode(w, r, &in); e != nil {
			Fail(r.Context(), w, e)
			return
		}
		u, _ := identity.UserFromContext(r.Context())
		a, e := s.Decide(r.Context(), u.ID, chi.URLParam(r, "id"), in.Status, in.Reason, publish)
		if e != nil {
			Fail(r.Context(), w, e)
			return
		}
		JSON(r.Context(), w, 200, a)
	})
}
func SafeDraft(in Object) Object {
	out := Object{}
	for _, k := range []string{"name", "display_name", "model_id", "description", "prompt", "protocol", "kind", "provider", "rule_ids", "skill_ids", "knowledge_base_ids", "tag_ids", "authorization_mode", "authorization_method", "skip_tls_verify", "package_file_name", "package_size_bytes", "package_sha256", "file_count", "fusion_config"} {
		if v, ok := in[k]; ok {
			out[k] = v
		}
	}
	if body, ok := in["content"].(string); ok {
		out["content"] = body
		if _, skill := in["package_files"]; skill {
			n := 0
			for pos := range body {
				if n == 8192 {
					out["content"] = body[:pos] + "…"
					break
				}
				n++
			}
		}
	}
	if files, ok := in["package_files"].([]string); ok {
		out["package_files"] = files[:min(len(files), 200)]
	}
	if v, ok := in["oauth_config"]; ok && v != nil {
		cfg, err := AsObject(v)
		if err == nil {
			safe := Object{}
			for _, k := range []string{"mode", "token_endpoint_auth_method", "scopes", "client_id"} {
				if s, ok := cfg[k].(string); ok {
					safe[k] = s
				}
			}
			for _, k := range []string{"authorization_url", "token_url", "registration_url"} {
				if s := reviewURL(cfg.String(k)); s != "" {
					safe[k] = s
				}
			}
			out["oauth_config"] = safe
		}
	}
	if v, ok := in["connectors"]; ok {
		b, e := json.Marshal(v)
		var links []struct {
			ID       string   `json:"connector_id"`
			Required *bool    `json:"required,omitempty"`
			Allow    []string `json:"tool_allowlist,omitempty"`
			Deny     []string `json:"tool_denylist,omitempty"`
		}
		if e == nil && json.Unmarshal(b, &links) == nil {
			out["connectors"] = links
		}
	}
	// These model configurations are produced by the typed model adapter, not raw input.
	for _, k := range []string{"advanced_config", "image_config", "video_config"} {
		if v, ok := in[k]; ok {
			out[k] = v
		}
	}
	for _, k := range []string{"base_url", "url"} {
		if s := reviewURL(in.String(k)); s != "" {
			out[k] = s
		}
	}
	return out
}
func reviewURL(raw string) string {
	u, e := url.Parse(raw)
	if e != nil || u.Host == "" {
		return ""
	}
	u.User = nil
	u.RawQuery = ""
	u.ForceQuery = false
	u.Fragment = ""
	return u.String()
}

// Compare display-safe projections only. Secret changes are flags, never old/new values.
func ReviewSummary(old, in Object) Object {
	summary := SafeDraft(in)
	previous := SafeDraft(old)
	changes := Object{}
	for k, v := range summary {
		if Hash(previous[k]) != Hash(v) {
			changes[k] = Object{"before": previous[k], "after": v}
		}
	}
	summary["changes"] = changes
	if in.Bool("_revokeCredentials") {
		summary["revokes_credentials"] = true
	}
	if (in.String("api_key") != "" && in.String("api_key") != old.String("api_key")) || (in["oauth_client_secret"] != nil && in.String("oauth_client_secret") != old.String("oauth_client_secret")) {
		summary["credential_changed"] = true
	}
	return summary
}
func AsObject(v any) (Object, error) {
	b, e := json.Marshal(v)
	if e != nil {
		return nil, e
	}
	var o Object
	e = json.Unmarshal(b, &o)
	return o, e
}
