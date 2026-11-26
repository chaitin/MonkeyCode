package app

import (
	"encoding/json"
	"fmt"
	"github.com/chaitin/MonkeyAI/runtime/internal/schedule"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"slices"
)

func (a *App) applyChatOptions(p *schedule.Plan, in chatScheduleInput, info *store.SessionInfo) error {
	if in.NewChat != nil && in.PageNewChat != nil {
		return fmt.Errorf("请只传一种新聊天选项")
	}
	target := in.NewChat
	if target == nil {
		target = in.PageNewChat
	}
	if target != nil {
		p.NewChat = *target
	}
	if p.NewChat && p.RunMode != info.Mode && p.RunMode == "bypassPermissions" {
		return fmt.Errorf("原授权模式已变更，请从定时任务页面确认执行设置")
	}
	if !p.NewChat && (in.Model != nil || in.Effort != nil || in.MediaModels != nil || in.Resources != nil || in.Expert != nil || in.Project != nil && *in.Project != info.ProjectID) {
		return fmt.Errorf("回原聊天执行时沿用该聊天的项目、专家、模型和资源；需要单独配置请设置 new_chat=true")
	}
	if !p.NewChat && target != nil {
		p.Project = info.ProjectID
	}
	for _, pair := range []struct{ src, dst *string }{{in.Color, &p.Color}, {in.Project, &p.Project}, {in.Model, &p.Model}, {in.Effort, &p.Effort}, {in.Expert, &p.Expert}} {
		if pair.src != nil {
			*pair.dst = *pair.src
		}
	}
	if in.Project != nil && *in.Project != "" && *in.Project != info.ProjectID {
		projects, err := store.Projects(a.opts.ProfileDir)
		if err != nil {
			return err
		}
		if !slices.ContainsFunc(projects, func(pr store.Project) bool { return pr.ID == *in.Project && !pr.Missing }) {
			return fmt.Errorf("项目未登记或不可用")
		}
		if info.Mode != "bypassPermissions" {
			return fmt.Errorf("请在目标项目会话或定时任务页面选择其他项目")
		}
	}
	if in.MediaModels != nil {
		if in.MediaModels.Image != nil {
			p.MediaModels.Image = *in.MediaModels.Image
		}
		if in.MediaModels.Video != nil {
			p.MediaModels.Video = *in.MediaModels.Video
		}
	}
	if in.Expert != nil || in.Resources != nil {
		expert, err := a.library.Expert(p.Expert)
		if err != nil {
			return err
		}
		if in.Resources != nil {
			choices := *in.Resources
			if len(choices) > 1000 {
				return fmt.Errorf("资源选项过多")
			}
			prefs := store.ResourcePreferences{}
			for _, c := range choices {
				if err = a.library.ValidateChange(c, expert); err != nil {
					return err
				}
				prefs, err = store.ChangeResourcePreferences(prefs, c)
				if err != nil {
					return err
				}
			}
			raw, err := json.Marshal(choices)
			if err != nil {
				return err
			}
			p.Resources = string(raw)
			if len(choices) == 0 {
				p.Resources = ""
			}
		}
	}
	if in.Attachments != nil {
		p.Attachments = *in.Attachments
	}
	return nil
}

func withScheduleBody(t scheduleTool) scheduleTool {
	props := t.InputSchema["properties"].(map[string]any)
	props["prompt"] = map[string]string{"type": "string", "description": "仅用于单步任务，例如「发送消息『早上好』」。多步请用 steps。"}
	props["steps"] = map[string]any{"type": "array", "minItems": 2, "items": map[string]string{"type": "string"}, "description": "执行步骤，每项只写一个动作及其约束，不手写编号。不与 prompt 同传。"}
	t.Description += "多步任务用 steps，系统逐项分行编号。例如核对收件人、发消息、检查回执是三项，不能作为一段 prompt。只有单步才用 prompt。触发日期、时间和频率只填在执行计划中；保留消息原文及任务所需的时间范围。"
	return t
}

// 创建和修改共享一份可写字段目录；运行身份和任务归属不接受模型输入。
func chatPlanTool(name string) scheduleTool {
	type obj = map[string]any
	str := func(desc string) obj { return obj{"type": "string", "description": desc} }
	object := func(props obj) obj { return obj{"type": "object", "properties": props, "additionalProperties": false} }
	array := func(item obj) obj { return obj{"type": "array", "items": item} }
	choice := object(obj{"kind": str("资源选择种类"), "id": str("资源 ID"), "ids": array(str("资源 ID")), "enabled": obj{"type": "boolean"}, "server": str("服务 ID"), "name": str("工具名"), "connectorId": str("连接器 ID"), "credentialId": str("已授权凭证 ID")})
	choice["required"] = []string{"kind"}
	attachment := object(obj{"name": str("附件文件名"), "uri": str("workspace:相对路径，或此任务查询回执中的已保存附件 URI")})
	attachment["required"] = []string{"name", "uri"}
	props := obj{
		"name":      obj{"type": "string", "maxLength": 48, "description": "任务名称，可省略；默认取指令首行或第一份附件名"},
		"rule":      obj{"type": "string", "pattern": pageRulePattern, "description": "重复菜单：daily 每天、weekdays 工作日、0 到 6 每周指定日（周日为 0）、interval:数量m 或 h（1 至 9999 分钟或小时）"},
		"recurring": obj{"type": "boolean", "enum": []bool{false}, "description": "仅在只执行一次时传 false；重复任务省略"},
		"clock":     obj{"type": "string", "pattern": "^([01][0-9]|2[0-3]):[0-5][0-9]$", "description": "开始时间 HH:mm"},
		"startDate": str("有效期开始日期 YYYY-MM-DD，新任务默认今天；固定间隔和单次任务请明确填写"), "endDate": str("有效期结束日期 YYYY-MM-DD（含当天）；新任务省略为长期，修改时用空串改为长期"),
		"new_chat": obj{"type": "boolean", "description": "自动执行时：true 每次新开一段聊天，false 始终使用同一段聊天。默认 true"}, "newChat": obj{"type": "boolean", "description": "与 new_chat 同义，不可同时填写"},
		"color":   str("颜色标签：blue、mint、apricot、purple、pink、sage 或 #RRGGBB，空串不选色；创建时省略随机分配，修改时省略保留"),
		"project": str("已登记且允许的项目 ID，空串为默认工作区"), "model": str("可选聊天模型 ID，空串跟随默认"), "effort": str("所选模型支持的思考档位，default 跟随模型"), "expert": str("专家 ID，空串为通用助理"), "mediaModels": object(obj{"image": str("图像模型 ID"), "video": str("视频模型 ID")}), "resources": array(choice), "attachments": array(attachment),
	}
	schema := object(props)
	desc := "创建任务前先确认自动执行的聊天去向。默认每次新开一段聊天。用户已明确指定去向或说按默认时直接采用；否则问「到点后，默认每次新开一段聊天，也可以始终用这段聊天。你想用哪种？」先列新聊天选项，等用户回答，不重复问。一次性任务只问这一次的去向。可和时间等澄清问题一起问。先读取当前时间，按页面的重复菜单和开始时间设置执行计划。提供指令或附件；正文只写要做什么，不复述触发时间或频率。"
	if name == "CronCreate" {
		props["zone"] = str("计划所在的 IANA 时区，例如 Asia/Shanghai；将页面时间解释为该时区的当地时间")
		schema["required"] = []string{"zone", "rule", "clock"}
	} else {
		props["rule"] = obj{"type": "string", "pattern": "^(daily|weekdays|[0-6]|interval:[1-9][0-9]{0,3}[mh]|cron:.+)$", "description": "每天、工作日、每周指定日或固定间隔；只有原任务已有 cron 规则时才可用 cron:五段表达式修改它。自动跟进不可切换规则"}
		props["endClock"] = str("仅当原任务已有结束时间时可改 HH:mm，传空串清除")
		props["enabled"] = obj{"type": "boolean", "description": "任务列表中的启用或暂停"}
		props["at"] = obj{"type": "integer", "description": "仅供修改已有自动跟进的绝对时间，Unix 毫秒"}
		props["id"] = str("当前会话任务 ID")
		props["revision"] = obj{"type": "integer", "minimum": 1}
		schema["required"] = []string{"id", "revision"}
		desc = "用查询到的 ID 和修订号修改原任务；只提交要改的字段。"
	}
	return withScheduleBody(scheduleTool{name, desc + singleRunFields + "。回原聊天时沿用其模型、专家、资源和项目；要独立配置须用新聊天。资源和附件数组替换原列表，空数组清除。", schema})
}
