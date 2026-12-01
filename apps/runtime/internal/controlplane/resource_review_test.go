// [INPUT]: 依赖隔离 HTTP 服务、成员写接口与专家包夹具。
// [OUTPUT]: 验证五类资源的审核单、依赖待审时停止导入，以及分享逐项回执、知识库权限快照与策略拒绝。
// [POS]: 成员资源写入契约回归；模型创建由 sync 包单独验证。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestMemberResourceContentApproval(t *testing.T) {
	var writes int
	server := httptest.NewServer(legacyExpertImportHTTP(func(w http.ResponseWriter, r *http.Request) {
		writes++
		w.WriteHeader(http.StatusAccepted)
		_ = json.NewEncoder(w).Encode(map[string]any{"id": sharingResourceID, "resource_id": sharingResourceID, "review_status": "pending", "approval_id": sharingGroup, "has_effective_content": false})
	}))
	defer server.Close()
	api := New(server.URL, func(context.Context) (string, error) { return "token", nil })
	defer api.Stop()
	c := NewResourceClient(api, sharingOwner)
	ctx := t.Context()
	inputs := map[string]map[string]any{
		"rule":      {"name": "Rule", "content": "instructions"},
		"expert":    {"name": "Expert", "prompt": "instructions"},
		"connector": {"name": "Connector", "url": "https://example.test/mcp", "authorization_mode": "none"},
	}
	check := func(detail *ResourceDetail, err error) {
		t.Helper()
		if err != nil || detail == nil || detail.ApprovalReceipt == nil || detail.ResourceID != sharingResourceID || detail.ApprovalID != sharingGroup || detail.ETag != "" || detail.Resource != nil {
			t.Fatalf("unexpected content approval: %+v %v", detail, err)
		}
	}
	for kind, input := range inputs {
		check(c.Save(ctx, kind, input, "", ""))
	}
	check(c.CreateSkill(ctx, "draft-skill", "description", "instructions"))
	kb, err := c.Knowledge(ctx, "save", map[string]any{"input": map[string]any{"name": "Draft KB", "description": ""}})
	if err != nil {
		t.Fatal(err)
	}
	check(kb.(*ResourceDetail), nil)
	before := writes
	pkg := expertImportFixture(t)
	pkg.Connectors = nil
	result, err := c.ImportExpert(ctx, pkg, nil)
	if err != nil || result.ApprovalReceipt == nil || result.ApprovalID != sharingGroup || result.PendingResource != "skill:analyzer" || result.FailedResource != "" || result.Expert != nil || len(result.Skills) != 0 || writes != before+1 {
		t.Fatalf("pending dependency was published or retried: %+v %v", result, err)
	}
}

func TestFirstDraftEditsUseOwnedApprovalInsteadOfPublishedRevision(t *testing.T) {
	approval := sharingGroup
	puts := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			_ = json.NewEncoder(w).Encode(map[string]any{"id": sharingResourceID, "ownership_type": "user", "enabled": false,
				"has_effective_content": false, "review_status": "rejected", "approval_id": approval, "draft": map[string]any{"name": "New name"}})
			return
		}
		puts++
		if r.Method != http.MethodPut || r.Header.Get("If-Match") != "" {
			t.Fatalf("unexpected first revision write: %s %v", r.Method, r.Header)
		}
		w.WriteHeader(http.StatusAccepted)
		_ = json.NewEncoder(w).Encode(map[string]any{"id": sharingResourceID, "resource_id": sharingResourceID, "approval_id": sharingOwner})
	}))
	defer server.Close()
	api := New(server.URL, func(context.Context) (string, error) { return "token", nil })
	defer api.Stop()
	c := NewResourceClient(api, sharingOwner)
	for _, kind := range []string{"rule", "skill", "expert", "connector", "kb"} {
		input := map[string]any{"name": "New name"}
		if kind == "rule" {
			input["content"] = "Updated instructions"
		}
		if kind == "kb" {
			input["description"] = "Updated description"
		}
		write := func() error {
			if kind == "kb" {
				_, err := c.Knowledge(t.Context(), "save", map[string]any{"id": sharingResourceID, "input": input, "draftApprovalId": sharingGroup})
				return err
			}
			_, err := c.SaveWithApproval(t.Context(), kind, input, sharingResourceID, "", sharingGroup)
			return err
		}
		approval = sharingGroup
		if kind == "kb" {
			if _, err := c.Knowledge(t.Context(), "get", map[string]any{"id": sharingResourceID}); err == nil {
				t.Fatal("draft visible to ordinary knowledge reads")
			}
			if _, err := c.Knowledge(t.Context(), "get", map[string]any{"id": sharingResourceID, "forEdit": true}); err != nil {
				t.Fatal(err)
			}
		} else if _, err := c.Get(t.Context(), kind, sharingResourceID); err == nil {
			t.Fatal("draft visible to published reads")
		}
		before := puts
		if err := write(); err != nil || puts != before+1 {
			t.Fatalf("%s failed: %v", kind, err)
		}
		approval = sharingOwner
		if err := write(); err == nil || puts != before+1 {
			t.Fatalf("%s overwrote a different review", kind)
		}
	}
}

func TestMemberShareResultsAndPolicyDenial(t *testing.T) {
	group := ShareOutcome{ResourceType: "rule", ResourceID: sharingResourceID, SubjectType: "group", SubjectID: sharingGroup, Status: "pending", ApprovalID: sharingOwner}
	user := ShareOutcome{ResourceType: "rule", ResourceID: sharingResourceID, SubjectType: "user", SubjectID: sharingUser, Status: "effective"}
	targets := ShareTargets{UserIDs: []string{sharingUser}, GroupIDs: []string{sharingGroup}}
	var status int
	var response any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Prefer") != "return=representation" {
			t.Error("missing per-target response preference")
		}
		w.WriteHeader(status)
		if status != http.StatusNoContent {
			_ = json.NewEncoder(w).Encode(response)
		}
	}))
	defer server.Close()
	api := New(server.URL, func(context.Context) (string, error) { return "token", nil })
	defer api.Stop()
	share := func() (*ShareResult, error) {
		return api.ChangeShares(t.Context(), "POST", "rule", sharingResourceID, targets)
	}
	for _, pending := range []string{"pending", "waiting_for_content", "denied"} {
		status = http.StatusAccepted
		if pending == "denied" {
			status = http.StatusOK
		}
		group.Status = pending
		response = map[string]any{"results": []ShareOutcome{group, user}}
		res, err := share()
		if err != nil || len(res.Results) != 2 || res.Results[0] != group || res.Results[1] != user {
			t.Fatalf("lost share result: %+v %v", res, err)
		}
	}
	status = http.StatusAccepted
	response = map[string]any{"results": []ShareOutcome{user, user}}
	if _, err := share(); err == nil {
		t.Fatal("duplicate result confirmed a different recipient")
	}
	group.Status, group.ApprovalID = "pending", ""
	response = map[string]any{"results": []ShareOutcome{group, user}}
	if _, err := share(); err == nil {
		t.Fatal("accepted pending share without its approval ID")
	}
	group.Status = "waiting_for_content"
	response = map[string]any{"results": []ShareOutcome{group, user}}
	if _, err := share(); err != nil {
		t.Fatal("a previously approved share can wait for content without an approval ID", err)
	}
	group.Status = "effective"
	response = map[string]any{"results": []ShareOutcome{group, user}}
	if _, err := share(); err == nil {
		t.Fatal("202 confirmed all recipients as effective")
	}
	status = http.StatusNoContent
	res, err := share()
	if err != nil || len(res.Results) != 2 || res.Results[1].Status != "effective" {
		t.Fatal("lost legacy 204", res, err)
	}
	status = http.StatusForbidden
	response = map[string]any{"error": map[string]any{"code": "member_resource_denied", "references": []ShareOutcome{user, group}}}
	if _, err := share(); err == nil || err.Error() != "member_resource_denied" {
		t.Fatal("lost policy denial", err)
	}
}

func TestKnowledgePermissionResultMatchesSubmittedSnapshot(t *testing.T) {
	user := map[string]any{"resource_type": "kb", "resource_id": sharingResourceID, "subject_type": "user", "subject_id": sharingUser, "access_level": "read_write", "status": "pending", "approval_id": sharingOwner}
	group := map[string]any{"resource_type": "kb", "resource_id": sharingResourceID, "subject_type": "group", "subject_id": sharingGroup, "access_level": "read_only", "status": "revoked"}
	levels := map[string]string{"user_id:" + sharingUser: "read_write"}
	check := func(rows []any, approval string, want bool) {
		t.Helper()
		if got := matchesKnowledgeGrants(rows, sharingResourceID, approval, levels); got != want {
			t.Fatalf("unexpected validity %v for %v, approval %q", got, rows, approval)
		}
	}
	check([]any{user, group}, sharingOwner, true)
	check([]any{user, group}, "", false)
	check([]any{user}, sharingGroup, false)
	check([]any{user, user}, sharingOwner, false)
	check([]any{group}, "", false)
	check([]any{nil}, sharingOwner, false)
	user["status"] = "denied"
	delete(user, "approval_id")
	check([]any{group, user}, "", true)
	user["resource_id"] = sharingGroup
	check([]any{group, user}, "", false)
}
