// [INPUT]: 成功的任务创建、读取、重命名和清单结果；定时任务仅索引短正文。
// [OUTPUT]: 投影完整会话的任务 ID 与真实名称，独立于历史分页和后台任务状态。
// [POS]: 任务名称的持久展示投影；不从脚本、描述或进程输出猜名称。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"encoding/json"
	"maps"
	"regexp"
	"strings"
	"unicode"
)

var manualTaskSubject = regexp.MustCompile(`^- (\S+) \[manual\]: (?:pending|in_progress|completed) — (.+)$`)
var taskSubjectDeps = regexp.MustCompile(` \[(?:blocked by|deps): [^\r\n]*\]$`)

// 只在名称索引和阅读页保留短预览，不复制整个提醒正文。
func shortScheduleText(prompt string) string {
	chars := []rune(strings.Join(strings.Fields(prompt), " "))
	for i, c := range chars[:min(len(chars), 9)] {
		if c != ':' && c != '：' {
			continue
		}
		time := i > 0 && i+1 < len(chars) && unicode.IsDigit(chars[i-1]) && unicode.IsDigit(chars[i+1])
		scheme := i+2 < len(chars) && chars[i+1] == '/' && chars[i+2] == '/'
		if i > 0 && !time && !scheme {
			return strings.TrimSpace(string(chars[:i]))
		}
		break
	}
	if len(chars) > 8 {
		return string(chars[:8]) + "…"
	}
	return string(chars)
}

type scheduleJobLabel struct {
	ID     string `json:"id"`
	Prompt string `json:"prompt"`
}

type ScheduleListSummary struct {
	Titles []string `json:"titles"`
	Total  int      `json:"total"`
}

// 列表取调用当时的结果，不用今天的任务清单改写历史。
func ScheduleListPreview(tool *ToolCall) *ScheduleListSummary {
	if tool.Status != "completed" || tool.Output == nil {
		return nil
	}
	var jobs []scheduleJobLabel
	if json.Unmarshal([]byte(*tool.Output), &jobs) != nil || jobs == nil {
		return nil
	}
	preview := &ScheduleListSummary{Titles: []string{}, Total: len(jobs)}
	for _, job := range jobs[:min(len(jobs), 2)] {
		if title := shortScheduleText(job.Prompt); title != "" {
			preview.Titles = append(preview.Titles, title)
		}
	}
	return preview
}

// SchedulePreview 在丢弃详情之前取得真实对象；找不到正文时不使用工具标题或编号。
func SchedulePreview(tool *ToolCall, subjects map[string]string) string {
	switch tool.Name {
	case "CronCreate", "ScheduleWakeup", "CronDelete":
		input := inputRecord(tool)
		if tool.Name != "CronDelete" {
			if prompt, _ := input["prompt"].(string); strings.TrimSpace(prompt) != "" {
				return shortScheduleText(prompt)
			}
		}
		id, _ := input["id"].(string)
		if tool.Name == "ScheduleWakeup" {
			id, _ = parseOutput(tool.Output)["loop_id"].(string)
		}
		return subjects["cron:"+id]
	}
	return ""
}

func projectTaskSubjects(info *SessionInfo, tool *ToolCall) {
	if tool.Status != "completed" || tool.Output == nil {
		return
	}
	changed := false
	set := func(idValue, subjectValue any) {
		id, idOK := idValue.(string)
		subject, subjectOK := subjectValue.(string)
		subject = strings.TrimSpace(subject)
		if !idOK || !subjectOK || id == "" || subject == "" || info.TaskSubjects[id] == subject {
			return
		}
		// 名称变化才换整份映射，通知端可与记录前的快照比较。
		if !changed {
			info.TaskSubjects = maps.Clone(info.TaskSubjects)
			if info.TaskSubjects == nil {
				info.TaskSubjects = map[string]string{}
			}
			changed = true
		}
		info.TaskSubjects[id] = subject
	}
	switch tool.Name {
	case "CronCreate", "ScheduleWakeup", "CronList":
		if tool.Name == "CronList" {
			var jobs []scheduleJobLabel
			if json.Unmarshal([]byte(*tool.Output), &jobs) == nil {
				for _, job := range jobs {
					if job.ID != "" {
						set("cron:"+job.ID, shortScheduleText(job.Prompt))
					}
				}
			}
		} else {
			job := parseOutput(tool.Output)
			id, _ := job["id"].(string)
			prompt, _ := job["prompt"].(string)
			if tool.Name == "ScheduleWakeup" {
				id, _ = job["loop_id"].(string)
			}
			if prompt == "" {
				prompt, _ = inputRecord(tool)["prompt"].(string)
			}
			if id != "" {
				set("cron:"+id, shortScheduleText(prompt))
			}
		}
	case "TaskCreate", "TaskGet":
		task := record(parseOutput(tool.Output)["task"])
		set(task["id"], task["subject"])
	case "TaskUpdate":
		input := inputRecord(tool)
		id, _ := input["task_id"].(string)
		if id != "" && strings.HasPrefix(*tool.Output, "Updated task "+id+":") {
			set(id, input["subject"])
		}
	case "TaskList":
		// manual 没有结果预览；进程结果和代理描述不属于清单任务名称。
		for _, line := range strings.Split(*tool.Output, "\n") {
			if match := manualTaskSubject.FindStringSubmatch(strings.TrimSuffix(line, "\r")); match != nil {
				set(match[1], taskSubjectDeps.ReplaceAllString(match[2], ""))
			}
		}
	}
}
