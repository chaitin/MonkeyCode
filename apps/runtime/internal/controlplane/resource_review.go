// [INPUT]: 依赖成员资源写入和分享接口的 HTTP 状态、审核单及逐项授权结果。
// [OUTPUT]: 返回已受理的资源标识和审核单，保留每位分享对象的实际状态。模型已受理但缺少审核单时返回空回执。
// [POS]: 控制面写回执边界；草稿无需正式版本，不进入可运行目录。 首版编辑识别依赖作者专属草稿和审核单。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

// 首版编辑详情只对作者返回。服务端在这里省略正式版本和 user 摘要。
func IsOwnerCreationDraft(row map[string]any, id, owner string) bool {
	draft, draftOK := row["draft"].(map[string]any)
	approval, _ := row["approval_id"].(string)
	_, err := store.ResourceID(approval)
	return owner != "" && id != "" && row["id"] == id && row["ownership_type"] == "user" && row["has_effective_content"] == false &&
		row["revision"] == nil && (row["review_status"] == "pending" || row["review_status"] == "rejected") &&
		draftOK && len(draft) > 0 && err == nil && (row["user"] == nil || userIDOf(row) == owner)
}

type ApprovalReceipt struct {
	ResourceID string `json:"resource_id"`
	ApprovalID string `json:"approval_id"`
}

func contentApproval(row map[string]any, expectedID string) (*ApprovalReceipt, error) {
	id, _ := row["resource_id"].(string)
	approval, _ := row["approval_id"].(string)
	if _, err := store.ResourceID(id); err != nil || expectedID != "" && expectedID != id || row["id"] != id {
		return nil, errors.New("invalid_resource_approval")
	}
	// 旧模型回执以 HTTP 202 和审核单表达待审，缺省 review_status。
	if status, present := row["review_status"]; present && status != "pending" {
		return nil, errors.New("invalid_resource_approval")
	}
	if _, err := store.ResourceID(approval); err != nil {
		return nil, errors.New("invalid_resource_approval")
	}
	return &ApprovalReceipt{ResourceID: id, ApprovalID: approval}, nil
}

func (c *ResourceClient) writeDetail(response *http.Response, id string) (*ResourceDetail, error) {
	if response.StatusCode != http.StatusAccepted {
		return c.detail(response, id, false)
	}
	var row map[string]any
	if err := readJSONBody(response, &row); err != nil {
		return nil, err
	}
	receipt, err := contentApproval(row, id)
	if err != nil {
		return nil, err
	}
	return &ResourceDetail{ApprovalReceipt: receipt}, nil
}

// WritePersonalModel 保留正式模型字段用于核对思考档位，202 只交付已验证的审核单。
func (a *API) WritePersonalModel(ctx context.Context, id string, input map[string]any) (map[string]any, error) {
	path, method := "/api/v1/models", http.MethodPost
	if id != "" {
		path, method = path+"/"+url.PathEscape(id), http.MethodPut
	}
	body, err := json.Marshal(input)
	if err != nil {
		return nil, err
	}
	response, err := a.Fetch(ctx, path, RequestOptions{Method: method, Body: body, NoRedirect: true})
	if err != nil {
		return nil, err
	}
	if response.StatusCode == http.StatusNoContent {
		response.Body.Close()
		return nil, nil
	}
	var row map[string]any
	err = readJSONBody(response, &row)
	if response.StatusCode == http.StatusAccepted {
		receipt, receiptErr := contentApproval(row, id)
		if err != nil || receiptErr != nil {
			// 服务端已受理。空回执让批量界面显示未确认并移出重试列表。
			return nil, nil
		}
		return map[string]any{"id": receipt.ResourceID, "approval_id": receipt.ApprovalID}, nil
	}
	return row, err
}

type ShareOutcome struct {
	ResourceType string `json:"resource_type"`
	ResourceID   string `json:"resource_id"`
	SubjectType  string `json:"subject_type"`
	SubjectID    string `json:"subject_id"`
	Status       string `json:"status"`
	ApprovalID   string `json:"approval_id,omitempty"`
	AccessLevel  string `json:"access_level,omitempty"`
}

func validApprovalID(status, id string) bool {
	if id == "" {
		return status != "pending"
	}
	_, err := store.ResourceID(id)
	return err == nil
}

// ChangeShares 只在校验所有权后调用。204 和旧版专家附注均表示整批已生效。
func (a *API) ChangeShares(ctx context.Context, method, kind, id string, targets ShareTargets) (*ShareResult, error) {
	body, err := json.Marshal(targets.Body(kind, id))
	if err != nil {
		return nil, err
	}
	response, err := a.Fetch(ctx, "/api/v1/resources/shares", RequestOptions{Method: method, Headers: http.Header{"Prefer": {"return=representation"}}, Body: body})
	if err != nil {
		return nil, err
	}
	var result ShareResult
	if response.StatusCode == http.StatusNoContent {
		response.Body.Close()
		if method == http.MethodDelete {
			return nil, nil
		}
	} else {
		if err := readJSONBody(response, &result); err != nil {
			return nil, err
		}
		if len(result.Results) > 0 {
			if !matchesShareTargets(result.Results, kind, id, targets, response.StatusCode) {
				return nil, errors.New("invalid_share_response")
			}
			return &result, nil
		}
		if response.StatusCode != http.StatusOK || kind != "expert" || result.UnsharedKnowledgeBases == nil {
			return nil, errors.New("invalid_share_response")
		}
	}
	for _, subject := range []struct {
		kind string
		ids  []string
	}{{"user", targets.UserIDs}, {"group", targets.GroupIDs}} {
		for _, target := range subject.ids {
			result.Results = append(result.Results, ShareOutcome{ResourceType: kind, ResourceID: id, SubjectType: subject.kind, SubjectID: target, Status: "effective"})
		}
	}
	return &result, nil
}

func matchesShareTargets(rows []ShareOutcome, kind, id string, targets ShareTargets, httpStatus int) bool {
	remaining := make(map[string]bool, len(targets.UserIDs)+len(targets.GroupIDs))
	for _, user := range targets.UserIDs {
		remaining["user/"+user] = true
	}
	for _, group := range targets.GroupIDs {
		remaining["group/"+group] = true
	}
	expectedStatus := http.StatusOK
	for _, row := range rows {
		key := row.SubjectType + "/" + row.SubjectID
		if !remaining[key] || row.ResourceType != kind || row.ResourceID != id || !validApprovalID(row.Status, row.ApprovalID) {
			return false
		}
		switch row.Status {
		case "pending", "waiting_for_content":
			expectedStatus = http.StatusAccepted
		case "effective", "denied", "revoked":
		default:
			return false
		}
		delete(remaining, key)
	}
	return len(remaining) == 0 && expectedStatus == httpStatus
}
