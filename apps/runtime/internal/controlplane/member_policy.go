// [INPUT]: 依赖当前账号的控制面 HTTP 客户端和六类资源策略信封。
// [OUTPUT]: 读取完整生效策略。原端点直接返回 404/405 时返回空策略。
// [POS]: 账号代理与专家 ZIP 提交共用的只读查询边界，每次读取都校验原始响应。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
)

type MemberResourcePolicy map[string]struct {
	Write string `json:"write"`
	Share string `json:"share"`
}

func (a *API) MemberPolicy(ctx context.Context) (MemberResourcePolicy, error) {
	response, err := a.Fetch(ctx, "/api/v1/settings/member_resource_policy", RequestOptions{
		NoRedirect: true, Headers: http.Header{"Cache-Control": {"no-store"}},
	})
	if IsStatus(err, http.StatusNotFound) || IsStatus(err, http.StatusMethodNotAllowed) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	const maxBytes = 64 * 1024
	var envelope struct {
		Value MemberResourcePolicy `json:"value"`
	}
	body, err := io.ReadAll(io.LimitReader(response.Body, maxBytes+1))
	if err != nil {
		return nil, err
	}
	invalid := errors.New("invalid_member_resource_policy")
	if response.StatusCode != http.StatusOK || len(body) > maxBytes || json.Unmarshal(body, &envelope) != nil {
		return nil, invalid
	}
	valid := func(mode string) bool { return mode == "allow" || mode == "approval" || mode == "deny" }
	for _, kind := range []string{"model", "kb", "skill", "expert", "connector", "rule"} {
		rule := envelope.Value[kind]
		if !valid(rule.Write) || !valid(rule.Share) {
			return nil, invalid
		}
	}
	return envelope.Value, nil
}
