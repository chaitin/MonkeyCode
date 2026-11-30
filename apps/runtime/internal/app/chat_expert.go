package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/expertflow"
)

const expertPreviewRule = "默认打开客户端预览卡，不需要用户说「先预览」；「先预览，不要直接保存」也是调用本工具的请求。不要另找预览工具、用文字或 JSON 代替卡片，或先在聊天里再问一次是否确认。只有用户在卡片上确认才写入；收到修改意见后按意见重新预览。未打开卡片时不要声称已展示预览。"

var expertCreateTool = scheduleTool{
	Name:        "ExpertCreate",
	Description: "个人专家的预览和保存步骤。新建时先用 ExpertCreateGuide：未选起点先选描述需求、用资料或从对话提炼；已明确起点就直接读取对应方法。草稿就绪后调用本工具。" + expertPreviewRule + "有工作流时，把所有独立流程放进 workflows，而不是只写在 prompt 里。skill_ids 用 SkillFind 的 account: 编号，步骤引用去前缀的编号。不分享、不切换专家；写入结果未知时不要重试。",
	InputSchema: map[string]any{"type": "object", "additionalProperties": false, "required": []string{"name", "prompt"}, "properties": map[string]any{
		"name": map[string]any{"type": "string", "maxLength": 200}, "prompt": map[string]any{"type": "string"}, "description": map[string]any{"type": "string"},
		"skill_ids": map[string]any{"type": "array", "uniqueItems": true, "items": map[string]any{"type": "string"}},
		"rules":     expertRefs("要绑定的账号规则"), "knowledge_bases": expertRefs("要绑定的知识库"),
		"required_connectors": expertRefs("专家必需的连接器"), "optional_connectors": expertRefs("可选连接器"),
		"default_model": map[string]any{"type": "string", "description": "默认对话模型的完整名称或编号；跟随默认时省略"},
		"workflows":     map[string]any{"type": "string", "description": flowFormat},
	}},
}

func (a *App) canCreateChatExpert() bool {
	return a.opts.UserID != "" && a.configSync != nil && a.resourceClient != nil && a.resources != nil
}

func (a *App) sessionManagementTools() []scheduleTool {
	tools := append(slices.Clip(skillTools), expertGetTool, expertSwitchTool)
	if !a.canCreateChatExpert() {
		return tools
	}
	return append(tools, expertGuideTool, expertCreateTool, expertUpdateTool, expertDeleteTool, expertFlowTool)
}

func (a *App) createChatExpert(ctx context.Context, raw json.RawMessage, confirm func(string) error, current func() error) (any, error) {
	if !a.canCreateChatExpert() {
		return nil, errors.New("请登录账号后创建个人专家")
	}
	if err := validateCatalogArgs([]scheduleTool{expertCreateTool}, expertCreateTool.Name, raw); err != nil {
		return nil, err
	}
	var p struct {
		expertBindings
		Name, Prompt, Description string
		SkillIDs                  []string `json:"skill_ids"`
		Workflows                 string
	}
	if err := json.Unmarshal(raw, &p); err != nil {
		return nil, errors.New("专家字段格式不正确")
	}
	p.Name, p.Description = strings.TrimSpace(p.Name), strings.TrimSpace(p.Description)
	if p.Name == "" || utf8.RuneCountInString(p.Name) > 200 || strings.TrimSpace(p.Prompt) == "" {
		return nil, errors.New("专家名称须为 1 至 200 个字，角色设定不能为空")
	}
	input := map[string]any{"name": p.Name, "prompt": p.Prompt}
	if strings.Contains(p.Prompt, expertflow.Marker) {
		return nil, errors.New("请使用 workflows 字段，而非修改角色正文中的保留标记")
	}
	bound := map[string]string{}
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
			bound[strings.TrimPrefix(id, "account:")] = label
			fmt.Fprintf(&preview, "\n- %s（%s）", label, id)
		}
		input["skill_ids"] = ids
	}
	fmt.Fprintf(&preview, "\n角色设定：\n%s", p.Prompt)
	if err := a.bindChatExpertResources(ctx, p.expertBindings, input, &preview); err != nil {
		return nil, err
	}
	if strings.Contains(preview.String(), previewMark) {
		return nil, errors.New("专家文本包含保留的预览标记")
	}
	var snapshot []expertflow.Route
	if p.Workflows != "" {
		routes, err := expertflow.Parse(p.Workflows)
		if err != nil {
			return nil, err
		}
		if err = expertflow.Bind(routes, bound); err != nil {
			return nil, err
		}
		input["prompt"], err = expertflow.Join(p.Prompt, routes)
		if err != nil {
			return nil, err
		}
		snapshot = routes
	}
	linked := a.resources.PackageFlows(ctx, "", slices.Sorted(maps.Keys(bound)))
	if len(snapshot) > 0 || len(linked) > 0 {
		preview.WriteString(flowPreview(nil, snapshot, bound, linked))
	}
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
	receipt := map[string]any{"revision": strings.Trim(detail.ETag, "\""), "status": "created", "id": detail.Resource["id"], "name": p.Name}
	if len(snapshot) > 0 || len(linked) > 0 {
		receipt["workflows"] = snapshot
		receipt["skills"] = bound
		receipt["linked"] = linked
	}
	return receipt, nil
}
