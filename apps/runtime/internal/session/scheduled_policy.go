package session

import (
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

const ScheduledPermissionMode = "bypassPermissions"

const scheduledRule = "当前输入是界面中已保存计划的一次执行，不是创建或修改计划的请求。现在直接完成任务，不再预约，不向用户提问，也不等待确认。缺少必要条件时请直接说明本次未能完成的原因。如果内容是提醒（例如‘提醒我看盘’），直接回复此刻应显示的提醒（例如‘该看盘了’）；应用按用户的通知设置展示结果，不要另设闹钟或自行弹窗。"

const adaptiveRule = "当前是原会话中自动跟进任务的一轮。直接完成本轮检查；结束前调用运行时的 ScheduleWakeup，传 delay_seconds 继续或 stop=true 结束，不要创建另一个任务。"

func scheduledRuleRef(profile string) engine.ResourceRef {
	return scheduledTextRef(profile, scheduledRule)
}
func scheduledTextRef(profile, rule string) engine.ResourceRef {
	version := hashHex([]byte(rule))
	return engine.ResourceRef{ID: "runtime/scheduled-execution", Path: filepath.Join(profile, "runtime", "rules", "schedule-"+version+".md"), Version: version, Enabled: true}
}

func prepareScheduledRule(profile string) error {
	for _, rule := range []string{scheduledRule, adaptiveRule} {
		path := scheduledTextRef(profile, rule).Path
		if b, e := os.ReadFile(path); e == nil && string(b) == rule {
			continue
		}
		if err := store.WriteDurable(path, []byte(rule)); err != nil {
			return err
		}
	}
	return nil
}

func applyScheduledPolicy(config *engine.ResourceConfig, profile string) {
	config.Rules = append(config.Rules, scheduledRuleRef(profile))
	config.BuiltinTools.Blacklist = append(slices.Clone(config.BuiltinTools.Blacklist), "AskUserQuestion", "CronCreate", "CronDelete", "ScheduleWakeup")
}

// 只投递本轮最后一次模型输出的可见正文，不复制思考、对话历史或工具返回值。
func schedulePreview(text string) string {
	text = strings.TrimSpace(text)
	n := 0
	for i := range text {
		if n == 240 {
			return text[:i] + "…"
		}
		n++
	}
	return text
}
