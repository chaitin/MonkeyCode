// [INPUT]: 成功的任务创建、读取、重命名和清单结果。
// [OUTPUT]: 投影完整会话的任务 ID 与真实名称，独立于历史分页和后台任务状态。
// [POS]: 任务名称的持久展示投影；不从脚本、描述或进程输出猜名称。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"maps"
	"regexp"
	"strings"
)

var manualTaskSubject = regexp.MustCompile(`^- (\S+) \[manual\]: (?:pending|in_progress|completed) — (.+)$`)
var taskSubjectDeps = regexp.MustCompile(` \[(?:blocked by|deps): [^\r\n]*\]$`)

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
