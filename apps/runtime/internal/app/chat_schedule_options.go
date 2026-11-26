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
	for _, pair := range []struct{ src, dst *string }{{in.Color, &p.Color}, {in.Notice, &p.Notice}, {in.Project, &p.Project}, {in.Model, &p.Model}, {in.Effort, &p.Effort}, {in.Expert, &p.Expert}} {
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

const chatSchedulePromptGuide = "任务正文只写触发后要做什么。多个动作按执行顺序分行编号，每步只写一个动作。例如：\n1. 汇总过去 24 小时的订单。\n2. 把汇总结果发到销售群。\n" +
	"只有一个动作就写一句话，不凑步骤。触发日期、时间和执行频率只填在执行计划中，不要在正文复述。例如，‘明天早上 09:00 发消息 hello’的正文写‘发送消息「hello」’。保留消息原文和任务所需的时间范围。"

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
	props := obj{"name": str("任务名称"), "prompt": str(chatSchedulePromptGuide), "zone": str("IANA 时区，如 Asia/Shanghai"), "cron": str("五段表达式，与 recurring 配套使用；不能与 rule 混用"), "recurring": obj{"type": "boolean"}, "rule": str("页面规则：daily、weekdays、0 至 6（周日为 0）、interval:15m、interval:2h、once，或 cron:五段表达式；自动跟进由 ScheduleWakeup 创建"), "clock": str("当地时间 HH:mm；日历与间隔规则使用"), "at": obj{"type": "integer", "description": "一次性任务或已有跟进的绝对执行时间，Unix 毫秒"}, "startDate": str("起始日期 YYYY-MM-DD；间隔任务必填"), "endDate": str("截止日期 YYYY-MM-DD，空串清除截止"), "endClock": str("时间窗口的本地结束时间 HH:mm，空串清除"), "expiresAt": obj{"type": "integer", "description": "精确截止的 Unix 毫秒，0 清除"}, "ongoing": obj{"type": "boolean", "description": "兼容旧调用：true 清除截止，false 显式限制七天。未指定期限的新任务默认长期有效"}, "enabled": obj{"type": "boolean"}, "new_chat": obj{"type": "boolean", "description": "自动执行时：true 表示每次新开一段聊天，false 表示始终使用同一段聊天。创建时默认 true；编辑时省略表示不改。"}, "newChat": obj{"type": "boolean", "description": "与 new_chat 同义，不可同时提供"}, "color": str("未指定时请省略：创建时随机分配预设色，编辑时保留原色。可指定预设颜色或 #RRGGBB，空串表示无色"), "notice": obj{"type": "string", "enum": []string{"all", "important", "none"}}, "project": str("已登记且允许的项目 ID，空串为默认工作区"), "model": str("聊天模型 ID，空串使用默认值"), "effort": str("思考档位，如 default、high；必须为选中模型支持的档位"), "expert": str("专家 ID，空串为通用助理"), "mediaModels": object(obj{"image": str("图像模型 ID"), "video": str("视频模型 ID")}), "resources": array(choice), "attachments": array(attachment)}
	schema := object(props)
	desc := "创建任务前先确认自动执行的聊天去向。默认每次新开一段聊天。用户已明确指定去向或说按默认时直接采用；否则问「到点后，默认每次新开一段聊天，也可以始终用这段聊天。你想用哪种？」先列新聊天选项，等用户回答，不重复问。一次性任务只问这一次的去向。可和时间等澄清问题一起问。先读取当前时间，使用 rule 或 cron+recurring 设置执行计划。提供指令或附件；正文只写要做什么，不复述触发时间或频率。无需截止时不要设置期限。"
	if name == "CronCreate" {
		schema["required"] = []string{"zone"}
	} else {
		props["id"] = str("当前会话任务 ID")
		props["revision"] = obj{"type": "integer", "minimum": 1}
		schema["required"] = []string{"id", "revision"}
		desc = "用查询到的 ID 和修订号修改原任务；只提交要改的字段。"
	}
	return scheduleTool{name, desc + "回原聊天时沿用其模型、专家、资源和项目；要独立配置须用新聊天。数组替换原列表，空数组清除。", schema}
}
