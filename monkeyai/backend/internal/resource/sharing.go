package resource

import (
	"context"
	"encoding/json"

	"errors"
	"net/http"
	"slices"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource/sqlc"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/rootgroup"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

type Shareable interface {
	LockOwned(context.Context, pgx.Tx, string, string) error
	TouchShared(context.Context, pgx.Tx, string) error
}

type ShareResource struct {
	Type string `json:"type"`
	ID   string `json:"id"`
}

type ShareInput struct {
	AccessLevel string          `json:"access_level,omitempty"`
	Resources   []ShareResource `json:"resources"`
	UserIDs     []string        `json:"user_ids"`
	GroupIDs    []string        `json:"group_ids"`
}

func SharedUsers(ctx context.Context, q Queryer, kind string, ids []string) (map[string][]Object, error) {
	users := make(map[string][]Object, len(ids))
	if len(ids) == 0 {
		return users, nil
	}
	for _, id := range ids {
		users[id] = []Object{}
	}
	rows, err := sqlc.New(q).ListSharedUsers(ctx, sqlc.ListSharedUsersParams{ResourceType: kind, ResourceIds: ids})
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		users[row.ResourceID] = append(users[row.ResourceID], Object{"id": row.ID, "name": row.Name, "email": row.Email})
	}
	return users, nil
}

func SharedGroups(ctx context.Context, q Queryer, kind string, ids []string) (map[string][]Object, error) {
	groups := make(map[string][]Object, len(ids))
	if len(ids) == 0 {
		return groups, nil
	}
	for _, id := range ids {
		groups[id] = []Object{}
	}
	rows, err := sqlc.New(q).ListSharedGroups(ctx, sqlc.ListSharedGroupsParams{ResourceType: kind, ResourceIds: ids})
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		group := Object{"id": row.ID, "name": row.Name, "parent_id": row.ParentID}
		if row.ID == rootgroup.ID {
			name, err := rootgroup.Name(ctx, nil)
			if err != nil {
				return nil, err
			}
			group["name"] = name
			group["parent_id"] = nil
		}
		groups[row.ResourceID] = append(groups[row.ResourceID], group)
	}
	return groups, nil
}

func (s *Store) RegisterSharing(router chi.Router, kinds map[string]Shareable) {
	s.registerShareList(router, kinds)
	share := func(w http.ResponseWriter, r *http.Request) {
		var input ShareInput
		if err := Decode(w, r, &input); err != nil {
			Fail(r.Context(), w, err)
			return
		}
		user, _ := identity.UserFromContext(r.Context())
		result, err := s.submitShare(r.Context(), user.ID, input, r.Method == http.MethodDelete, kinds)
		if err != nil {
			Fail(r.Context(), w, err)
			return
		}
		if result != nil {
			items, _ := result["results"].([]ShareResult)
			allApplied := len(items) > 0
			for _, v := range items {
				allApplied = allApplied && v.Status == "effective"
			}
			if allApplied && result["unshared_knowledge_bases"] == nil && !strings.Contains(r.Header.Get("Prefer"), "return=representation") {
				w.WriteHeader(http.StatusNoContent)
				return
			}
			JSON(r.Context(), w, ShareResponseStatus(result), result)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
	router.Post("/resources/shares", share)
	router.Delete("/resources/shares", share)
}

func (s *Store) Share(ctx context.Context, actor string, input ShareInput, revoke bool, kinds map[string]Shareable) error {
	_, err := s.submitShare(ctx, actor, input, revoke, kinds)
	return err
}
func (s *Store) submitShare(ctx context.Context, actor string, input ShareInput, revoke bool, kinds map[string]Shareable) (Object, error) {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	if err = LockReviewOwner(ctx, tx, actor); err != nil {
		return nil, err
	}
	result, err := shareInTx(ctx, tx, actor, input, revoke, kinds)
	if err != nil {
		return nil, err
	}
	return result, tx.Commit(ctx)
}
func normalizeShare(actor string, input ShareInput, kinds map[string]Shareable) (ShareInput, error) {
	if len(input.Resources) == 0 || len(input.Resources) > 100 || len(input.UserIDs)+len(input.GroupIDs) == 0 || len(input.UserIDs)+len(input.GroupIDs) > 100 {
		return input, InvalidCode("sharing_invalid", "resources 必须包含 1—100 项，user_ids 和 group_ids 合计必须包含 1—100 项")
	}
	if input.AccessLevel != "" && input.AccessLevel != "read_only" && input.AccessLevel != "read_write" {
		return input, Invalid("权限必须为只读或读写")
	}
	for _, item := range input.Resources {
		if input.AccessLevel != "" && item.Type != "kb" {
			return input, Invalid("仅知识库分享支持选择读写权限")
		}
	}
	input.Resources = slices.Clone(input.Resources)
	input.UserIDs = slices.Clone(input.UserIDs)
	input.GroupIDs = slices.Clone(input.GroupIDs)
	for _, item := range input.Resources {
		if kinds[item.Type] == nil {
			return input, InvalidCode("sharing_invalid", "不支持分享此资源类型")
		}
		if !validUUID(item.ID) {
			return input, InvalidCode("sharing_invalid", "资源 ID 必须是 UUID")
		}
	}
	for _, id := range input.UserIDs {
		if !validUUID(id) {
			return input, InvalidCode("sharing_invalid", "用户 ID 必须是 UUID")
		}
		if strings.EqualFold(id, actor) {
			return input, InvalidCode("sharing_self_denied", "不能分享给自己")
		}
	}
	for _, id := range input.GroupIDs {
		if !validUUID(id) {
			return input, InvalidCode("sharing_invalid", "分组 ID 必须是 UUID")
		}
	}
	for i := range input.Resources {
		input.Resources[i].ID = strings.ToLower(input.Resources[i].ID)
	}
	for i := range input.UserIDs {
		input.UserIDs[i] = strings.ToLower(input.UserIDs[i])
	}
	for i := range input.GroupIDs {
		input.GroupIDs[i] = strings.ToLower(input.GroupIDs[i])
	}
	slices.SortFunc(input.Resources, func(a, b ShareResource) int {
		if n := strings.Compare(a.Type, b.Type); n != 0 {
			return n
		}
		return strings.Compare(a.ID, b.ID)
	})
	input.Resources = slices.Compact(input.Resources)
	slices.Sort(input.UserIDs)
	input.UserIDs = slices.Compact(input.UserIDs)
	slices.Sort(input.GroupIDs)
	input.GroupIDs = slices.Compact(input.GroupIDs)
	return input, nil
}

// Validate the resource and distinguish an author's first draft from published content.
func ownedShareTarget(ctx context.Context, tx pgx.Tx, actor string, item ShareResource, kind Shareable) (bool, error) {
	if e := kind.LockOwned(ctx, tx, item.ID, actor); e != nil {
		if !errors.Is(e, NotFound) && !errors.Is(e, pgx.ErrNoRows) {
			return false, e
		}
		act, e := draftAction(ctx, tx, item.Type, item.ID, actor)
		if e != nil {
			return false, e
		}
		if act != "create" {
			return false, NotFound
		}
		return false, nil
	}
	return true, nil
}
func validateRecipients(ctx context.Context, tx pgx.Tx, users, groups []string) error {
	q := sqlc.New(tx)
	if len(users) > 0 {
		rows, e := q.LockRecipients(ctx, users)
		if e != nil {
			return e
		}
		if len(rows) != len(users) {
			return InvalidCode("sharing_recipient_invalid", "接收用户不存在或已停用")
		}
	}
	ids := slices.DeleteFunc(slices.Clone(groups), func(id string) bool { return id == rootgroup.ID })
	if len(ids) > 0 {
		rows, e := q.LockShareGroups(ctx, ids)
		if e != nil {
			return e
		}
		if len(rows) != len(ids) {
			return InvalidCode("sharing_recipient_invalid", "接收分组不存在或已删除")
		}
	}
	return nil
}

type shareItem struct {
	Resource                      ShareResource
	SubjectType, SubjectID, Level string
}

func (i shareItem) grant() Object {
	return Object{i.SubjectType + "_id": i.SubjectID, "access_level": i.Level}
}
func shareInTx(ctx context.Context, tx pgx.Tx, actor string, input ShareInput, revoke bool, kinds map[string]Shareable) (Object, error) {
	input, err := normalizeShare(actor, input, kinds)
	if err != nil {
		return nil, err
	}
	if !revoke {
		if err = validateRecipients(ctx, tx, input.UserIDs, input.GroupIDs); err != nil {
			return nil, err
		}
	}
	var pending []shareItem
	var results []ShareResult
	unpublished := false
	waiting := false
	var directWithoutContent []shareItem
	for _, r := range input.Resources {
		live, e := ownedShareTarget(ctx, tx, actor, r, kinds[r.Type])
		if e != nil {
			return nil, e
		}
		unpublished = unpublished || !live
		if revoke {
			if e = withdrawItems(ctx, tx, actor, r, input.UserIDs, input.GroupIDs, false, false, "已撤回"); e != nil {
				return nil, e
			}
			if e = revokeGrants(ctx, tx, r, input.UserIDs, input.GroupIDs); e != nil {
				return nil, e
			}
			if live {
				if e = kinds[r.Type].TouchShared(ctx, tx, r.ID); e != nil {
					return nil, e
				}
			}
			if e = Audit(ctx, tx, actor, r.Type, r.ID, "unshare"); e != nil {
				return nil, e
			}
			continue
		}
		current, e := Grants(ctx, tx, r.Type, r.ID)
		if e != nil {
			return nil, e
		}
		old := map[string]string{}
		for _, g := range current {
			old[subjectKey(g)] = g.String("access_level")
		}
		var direct, expand []shareItem
		bySubject := map[string]string{}
		if !live {
			rows, e := sqlc.New(tx).LatestApprovedSubjects(ctx, sqlc.LatestApprovedSubjectsParams{RequesterID: actor, ResourceType: r.Type, ResourceID: r.ID})
			if e != nil {
				return nil, e
			}
			for _, v := range rows {
				bySubject[v.SubjectType+":"+v.SubjectID] = v.ApprovalID
			}
		}
		if input.AccessLevel != "" {
			if e = withdrawItems(ctx, tx, actor, r, input.UserIDs, input.GroupIDs, false, true, "已被新的授权设置替代"); e != nil {
				return nil, e
			}
		}
		for _, subject := range []struct {
			kind string
			ids  []string
		}{{"user", input.UserIDs}, {"group", input.GroupIDs}} {
			for _, id := range subject.ids {
				entry := shareItem{r, subject.kind, id, input.AccessLevel}
				prev := old[subjectKey(entry.grant())]
				level, expands := shareChange(prev, entry.Level)
				entry.Level = level
				if expands {
					expand = append(expand, entry)
					continue
				}
				if prev != entry.Level {
					direct = append(direct, entry)
				}
				if live {
					results = append(results, shareResult(entry, "effective", ""))
				} else {
					results = append(results, shareResult(entry, "waiting_for_content", bySubject[entry.SubjectType+":"+entry.SubjectID]))
				}
			}
		}
		if len(expand) > 0 {
			mode, e := MemberMode(ctx, tx, actor, r.Type, "share")
			if errors.Is(e, policyDenied) {
				for _, i := range expand {
					results = append(results, shareResult(i, "denied", ""))
				}
			} else if e != nil {
				return nil, e
			} else if mode == "approval" {
				pending = append(pending, expand...)
				waiting = waiting || !live
			} else {
				direct = append(direct, expand...)
				if !live {
					directWithoutContent = append(directWithoutContent, expand...)
				} else {
					for _, i := range expand {
						results = append(results, shareResult(i, "effective", ""))
					}
				}
			}
		}
		if len(direct) > 0 {
			if e = applyShareItems(ctx, tx, actor, r, direct, false); e != nil {
				return nil, e
			}
			if live {
				if e = kinds[r.Type].TouchShared(ctx, tx, r.ID); e != nil {
					return nil, e
				}
			}
			if e = Audit(ctx, tx, actor, r.Type, r.ID, "share"); e != nil {
				return nil, e
			}
		}
	}
	if len(directWithoutContent) > 0 {
		req, e := queueShareItems(ctx, tx, actor, "share", directWithoutContent)
		if e != nil {
			return nil, e
		}
		if e = sqlc.New(tx).AutoApproveShare(ctx, req); e != nil {
			return nil, e
		}
		for _, i := range directWithoutContent {
			results = append(results, shareResult(i, "waiting_for_content", req))
		}
	}
	if len(pending) > 0 {
		req, e := queueShareItems(ctx, tx, actor, "share", pending)
		if e != nil {
			return nil, e
		}
		for _, i := range pending {
			results = append(results, shareResult(i, "pending", req))
		}
	}
	out, e := resultsResponse(results, !unpublished)
	if e == nil && out != nil {
		experts := map[string]bool{}
		for _, v := range results {
			if v.ResourceType == "expert" && v.Status != "denied" {
				experts[v.ResourceID] = true
			}
		}
		if len(experts) > 0 {
			ids := make([]string, 0, len(experts))
			for id := range experts {
				ids = append(ids, id)
			}
			books, err := DecodeObjects(sqlc.New(tx).UnshareableExpertKnowledge(ctx, ids))
			if err != nil {
				return nil, err
			}
			var skipped []Object
			for _, book := range books {
				ok, err := Accessible(ctx, tx, "kb", book, actor)
				if err != nil {
					return nil, err
				}
				name := "不可访问的知识库"
				if ok {
					name = book.String("name")
				}
				skipped = append(skipped, Object{"id": book.String("id"), "name": name, "reason": "cannot_manage_visibility"})
			}
			if len(skipped) > 0 {
				out["unshared_knowledge_bases"] = skipped
			}
		}
	}
	if out != nil && waiting {
		out["waiting_for_content"] = true
	}
	return out, e
}
func revokeGrants(ctx context.Context, tx pgx.Tx, r ShareResource, users, groups []string) error {
	q := sqlc.New(tx)
	if len(users) > 0 {
		if _, e := q.RevokeShares(ctx, sqlc.RevokeSharesParams{ResourceType: r.Type, ResourceID: r.ID, UserIds: users}); e != nil {
			return e
		}
	}
	if len(groups) > 0 {
		if _, e := q.RevokeGroupShares(ctx, sqlc.RevokeGroupSharesParams{ResourceType: r.Type, ResourceID: r.ID, GroupIds: groups}); e != nil {
			return e
		}
		if slices.Contains(groups, rootgroup.ID) {
			_, e := q.RevokeAllShares(ctx, sqlc.RevokeAllSharesParams{ResourceType: r.Type, ResourceID: r.ID})
			return e
		}
	}
	return nil
}
func applyShareItems(ctx context.Context, tx pgx.Tx, actor string, r ShareResource, items []shareItem, approval bool) error {
	if r.Type == "kb" {
		cur, e := Grants(ctx, tx, r.Type, r.ID)
		if e != nil {
			return e
		}
		merged := map[string]Object{}
		for _, g := range cur {
			merged[subjectKey(g)] = g
		}
		for _, i := range items {
			g := i.grant()
			if approval {
				if _, expand := shareChange(merged[subjectKey(g)].String("access_level"), i.Level); !expand {
					continue
				}
			}
			merged[subjectKey(g)] = g
		}
		out := make([]Object, 0, len(merged))
		for _, g := range merged {
			out = append(out, g)
		}
		return SaveKbGrants(ctx, tx, r.ID, actor, out, true)
	}
	q := sqlc.New(tx)
	var users, groups []string
	for _, i := range items {
		switch {
		case i.SubjectType == "user":
			users = append(users, i.SubjectID)
		case i.SubjectID == rootgroup.ID:
			if _, e := q.CreateAllShares(ctx, sqlc.CreateAllSharesParams{ResourceType: r.Type, ResourceID: r.ID, GrantedByUserID: actor}); e != nil {
				return e
			}
		default:
			groups = append(groups, i.SubjectID)
		}
	}
	if len(users) > 0 {
		if _, e := q.CreateShares(ctx, sqlc.CreateSharesParams{ResourceType: r.Type, ResourceID: r.ID, UserIds: users, GrantedByUserID: actor}); e != nil {
			return e
		}
	}
	if len(groups) > 0 {
		_, e := q.CreateGroupShares(ctx, sqlc.CreateGroupSharesParams{ResourceType: r.Type, ResourceID: r.ID, GroupIds: groups, GrantedByUserID: actor})
		return e
	}
	return nil
}
func queueShareItems(ctx context.Context, tx pgx.Tx, actor, action string, items []shareItem) (string, error) {
	r := items[0].Resource
	req, e := queueRequest(ctx, tx, actor, r.Type, r.ID, action, Object{"name": resourceName(ctx, tx, r.Type, r.ID)})
	if e != nil {
		return "", e
	}
	batch := make([]Object, 0, len(items))
	for _, i := range items {
		batch = append(batch, Object{"resource_type": i.Resource.Type, "resource_id": i.Resource.ID, "subject_type": i.SubjectType, "subject_id": i.SubjectID, "access_level": i.Level})
	}
	b, e := json.Marshal(batch)
	if e != nil {
		return "", e
	}
	return req, sqlc.New(tx).InsertShareItems(ctx, sqlc.InsertShareItemsParams{ApprovalID: req, Items: b})
}
func SharePublisher(kinds map[string]Shareable) Publish {
	return func(ctx context.Context, tx pgx.Tx, a Approval, _ Object) error {
		rows, e := sqlc.New(tx).RequestedShareItems(ctx, a.ID)
		if e != nil {
			return e
		}
		if len(rows) == 0 {
			return Invalid("没有待授权的分享明细")
		}
		for pos := 0; pos < len(rows); {
			first := rows[pos]
			r := ShareResource{first.ResourceType, first.ResourceID}
			kind := kinds[r.Type]
			if kind == nil {
				return Invalid("不支持分享此资源类型")
			}
			live, e := ownedShareTarget(ctx, tx, a.RequesterID, r, kind)
			if e != nil {
				return e
			}
			if _, e = MemberMode(ctx, tx, a.RequesterID, r.Type, "share"); e != nil {
				return e
			}
			var us, gs []string
			var items []shareItem
			for pos < len(rows) && rows[pos].ResourceType == r.Type && rows[pos].ResourceID == r.ID {
				v := rows[pos]
				items = append(items, shareItem{r, v.SubjectType, v.SubjectID, v.AccessLevel})
				if v.SubjectType == "user" {
					us = append(us, v.SubjectID)
				} else {
					gs = append(gs, v.SubjectID)
				}
				pos++
			}
			if e = validateRecipients(ctx, tx, us, gs); e != nil {
				return e
			}
			if e = applyShareItems(ctx, tx, a.RequesterID, r, items, true); e != nil {
				return e
			}
			if live {
				if e = kind.TouchShared(ctx, tx, r.ID); e != nil {
					return e
				}
			}
			if e = Audit(ctx, tx, a.RequesterID, r.Type, r.ID, "share"); e != nil {
				return e
			}
		}
		return nil
	}
}

func validUUID(id string) bool {
	if len(id) != 36 {
		return false
	}
	for i, ch := range id {
		if i == 8 || i == 13 || i == 18 || i == 23 {
			if ch != '-' {
				return false
			}
		} else if !(ch >= '0' && ch <= '9' || ch >= 'a' && ch <= 'f' || ch >= 'A' && ch <= 'F') {
			return false
		}
	}
	return true
}
