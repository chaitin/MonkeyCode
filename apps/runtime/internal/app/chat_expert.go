package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
)

var expertCreateTool = scheduleTool{
	Name:        "ExpertCreate",
	Description: "用户明确要创建可选用的个人专家时使用，无需 ZIP 或导入。name 为名称，prompt 为完整角色设定，description 为可选简介。需要关联已有技能时，先用 SkillFind 查询并传入 account: 编号；不要使用工作区草稿。原对话确认后才保存，不分享也不切换当前专家。仅讨论方案或要求导出专家包时不要调用。未获成功回执不要自动重试。",
	InputSchema: map[string]any{"type": "object", "additionalProperties": false, "required": []string{"name", "prompt"}, "properties": map[string]any{
		"name": map[string]any{"type": "string", "maxLength": 200}, "prompt": map[string]any{"type": "string"}, "description": map[string]any{"type": "string"},
		"skill_ids": map[string]any{"type": "array", "uniqueItems": true, "items": map[string]any{"type": "string"}},
	}},
}

func (a *App) canCreateChatExpert() bool {
	return a.opts.UserID != "" && a.configSync != nil && a.resourceClient != nil && a.resources != nil
}

func (a *App) sessionManagementTools() []scheduleTool {
	if !a.canCreateChatExpert() {
		return skillTools
	}
	return append(slices.Clip(skillTools), expertCreateTool)
}

func (a *App) createChatExpert(ctx context.Context, raw json.RawMessage, confirm func(string) error, current func() error) (any, error) {
	if !a.canCreateChatExpert() {
		return nil, errors.New("请登录账号后创建个人专家")
	}
	if err := validateCatalogArgs([]scheduleTool{expertCreateTool}, expertCreateTool.Name, raw); err != nil {
		return nil, err
	}
	var p struct {
		Name, Prompt, Description string
		SkillIDs                  []string `json:"skill_ids"`
	}
	if err := json.Unmarshal(raw, &p); err != nil {
		return nil, errors.New("专家字段格式不正确")
	}
	p.Name, p.Description = strings.TrimSpace(p.Name), strings.TrimSpace(p.Description)
	if p.Name == "" || utf8.RuneCountInString(p.Name) > 200 || strings.TrimSpace(p.Prompt) == "" {
		return nil, errors.New("专家名称须为 1 至 200 个字，角色设定不能为空")
	}
	input := map[string]any{"name": p.Name, "prompt": p.Prompt}
	var preview strings.Builder
	fmt.Fprintf(&preview, "将「%s」创建到你的个人专家列表？", p.Name)
	if p.Description != "" {
		input["description"] = p.Description
		fmt.Fprintf(&preview, "\n简介：%s", p.Description)
	}
	if len(p.SkillIDs) != 0 {
		visible := map[string]string{}
		for _, s := range a.resources.ServerSkills() {
			visible["account:"+s.ID] = s.Name
		}
		ids := make([]any, 0, len(p.SkillIDs))
		preview.WriteString("\n关联技能：")
		for _, id := range p.SkillIDs {
			label, ok := visible[id]
			if !ok {
				return nil, errors.New("请用 SkillFind 选择当前账号可见的技能，不能关联工作区草稿或未知技能")
			}
			delete(visible, id) // 同一项不能重复关联。
			ids = append(ids, strings.TrimPrefix(id, "account:"))
			fmt.Fprintf(&preview, "\n- %s（%s）", label, id)
		}
		input["skill_ids"] = ids
	}
	fmt.Fprintf(&preview, "\n角色设定：\n%s", p.Prompt)
	if err := current(); err != nil {
		return nil, err
	}
	if err := confirm(preview.String()); err != nil {
		return nil, err
	}
	if err := current(); err != nil {
		return nil, err
	}
	writeCtx, attempt := controlplane.TrackWriteAttempt(ctx)
	detail, err := a.resourceClient.Save(writeCtx, "expert", input, "", "")
	if err != nil {
		if !attempt.OutcomeUnknown(err) {
			return nil, fmt.Errorf("未创建专家：%w", err)
		}
		// 原请求可能已超时；单独核对目录，不能用旧列表推断写入失败。
		refreshCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
		defer cancel()
		a.resources.RefreshAfterMutation(refreshCtx, []string{"experts"})
		if refreshCtx.Err() != nil || a.resources.Status()["experts"]["state"] != "ok" {
			return nil, fmt.Errorf("专家创建结果未知，未能核实最新列表。请稍后刷新个人专家列表，不要重复创建：%w", err)
		}
		return nil, fmt.Errorf("专家创建结果未知，已刷新个人专家列表。请核对列表，不要重复创建：%w", err)
	}
	a.afterResourceWrite(ctx, "expert", "", detail, "background")
	return map[string]any{"status": "created", "id": detail.Resource["id"], "name": p.Name}, nil
}
