// [INPUT]: 依赖会话元信息、工具调用、工具结果与任务通知。
// [OUTPUT]: 投影后台命令和子代理任务，续跑保留用户停止记录，按类型生成列表与通知共用的运行摘要。
// [POS]: store 的任务投影规则；实时记录和历史恢复共用。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import "encoding/json"

// 会话任务的投影：后台命令和子代理的身份与状态，从父会话自己的工具调用、结果和任务通知里得出。
// 子代理的过程在它的子会话里；这里只记它是谁、跑没跑完、子会话是哪个。实时路径和恢复重放共用。

var shellTools = map[string]bool{"Bash": true, "Cmd": true, "PowerShell": true}

// TaskSummary 按类型标记仍在运行的工作。完成提醒只等待子代理。
type TaskSummary struct {
	AgentsRunning    bool `json:"agentsRunning"`
	ProcessesRunning bool `json:"processesRunning"`
	Settled          bool `json:"settled"`
}

func (info *SessionInfo) TaskSummary() TaskSummary {
	var summary TaskSummary
	if info.Tasks == nil {
		return summary
	}
	for _, task := range *info.Tasks {
		if task.Status != "running" {
			summary.Settled = true
			continue
		}
		switch task.Type {
		case "agent":
			summary.AgentsRunning = true
		case "process":
			summary.ProcessesRunning = true
		}
	}
	return summary
}

func parseOutput(output *string) map[string]any {
	if output == nil || *output == "" {
		return map[string]any{}
	}
	var value any
	if err := json.Unmarshal([]byte(*output), &value); err != nil {
		return map[string]any{}
	}
	if m := record(value); m != nil {
		return m
	}
	return map[string]any{}
}

func inputRecord(tool *ToolCall) map[string]any {
	if len(tool.Input) == 0 {
		return map[string]any{}
	}
	var value any
	if err := json.Unmarshal(tool.Input, &value); err != nil {
		return map[string]any{}
	}
	if m := record(value); m != nil {
		return m
	}
	return map[string]any{}
}

func findTask(info *SessionInfo, predicate func(task *Task) bool) *Task {
	if info.Tasks == nil {
		return nil
	}
	for i := range *info.Tasks {
		if predicate(&(*info.Tasks)[i]) {
			return &(*info.Tasks)[i]
		}
	}
	return nil
}

func upsertTask(info *SessionInfo, task Task) *Task {
	if info.Tasks == nil {
		info.Tasks = &[]Task{}
	}
	tasks := *info.Tasks
	for i := range tasks {
		if tasks[i].Type == task.Type && tasks[i].ID == task.ID {
			task.UserStops = append([]int64(nil), tasks[i].UserStops...)
			tasks[i] = task
			return &tasks[i]
		}
	}
	tasks = append(tasks, task)
	*info.Tasks = tasks
	return &tasks[len(tasks)-1]
}

// launchAgentTask：Agent 工具一被调用就登记为子代理任务；前台和后台都算，状态由结果或任务通知收尾。
func launchAgentTask(info *SessionInfo, tool *ToolCall, at int64) *Task {
	if tool.Name != "Agent" {
		return nil
	}
	input := inputRecord(tool)
	if existing := findTask(info, func(task *Task) bool { return task.Type == "agent" && task.ID == tool.ID }); existing != nil {
		return existing
	}
	agentType := str(input["subagent_type"])
	subject := str(input["description"])
	if subject == "" {
		subject = str(input["name"])
	}
	if subject == "" {
		subject = agentType
	}
	if subject == "" {
		subject = tool.Title
	}
	return upsertTask(info, Task{ID: tool.ID, Type: "agent", Status: "running", Subject: subject, AgentType: agentType, Background: input["run_in_background"] == true, ToolCallID: tool.ID, StartedAt: at})
}

// settleTask：工具结果或 agent_result 到达时更新任务。
func settleTask(info *SessionInfo, tool *ToolCall, at int64) *Task {
	output := parseOutput(tool.Output)
	input := inputRecord(tool)
	isError := tool.IsError != nil && *tool.IsError
	if tool.Name == "SendMessage" {
		agentID := str(output["agentId"])
		if isError || output["status"] != "async_launched" || agentID == "" {
			return nil
		}
		existing := findTask(info, func(task *Task) bool { return task.Type == "agent" && task.AgentID == agentID })
		// 同一结果重投不能把已经完成的这一轮重新标成运行中
		if existing != nil && existing.LastToolCallID == tool.ID {
			return existing
		}
		next := Task{ID: tool.ID, Type: "agent", Status: "running", AgentID: agentID, Background: true, ToolCallID: tool.ID, LastToolCallID: tool.ID, StartedAt: at}
		subject := str(input["summary"])
		if existing != nil {
			next.ID = existing.ID
			next.ToolCallID = existing.ToolCallID
			next.AgentType = existing.AgentType
			next.SessionID = existing.SessionID
			next.Command = existing.Command
			if subject == "" {
				subject = existing.Subject
			}
		}
		if subject == "" {
			subject = str(input["message"])
		}
		if subject == "" {
			subject = tool.Title
		}
		next.Subject = subject
		return upsertTask(info, next)
	}
	if tool.Name == "Agent" {
		task := launchAgentTask(info, tool, tool.StartedAt)
		if task == nil {
			return nil
		}
		agentID := str(output["agentId"])
		if agentID == "" {
			agentID = str(output["task_id"])
		}
		if agentID == "" {
			agentID = str(output["agent_id"])
		}
		if agentID != "" {
			task.AgentID = agentID
		}
		if output["status"] == "running" || task.Status != "running" {
			return task
		}
		if isError || output["status"] == "error" {
			task.Status = "error"
		} else {
			task.Status = "completed"
		}
		finished := at
		task.FinishedAt = &finished
		return task
	}
	promoted := shellTools[tool.Name] && output["task_type"] == "process"
	taskID := str(output["task_id"])
	if (input["run_in_background"] != true && !promoted) || output["status"] != "running" || taskID == "" {
		return nil
	}
	command := str(input["command"])
	subject := str(input["description"])
	if subject == "" {
		subject = command
	}
	if subject == "" {
		subject = tool.Title
	}
	return upsertTask(info, Task{ID: taskID, Type: "process", Status: "running", Subject: subject, Command: command, Background: true, ToolCallID: tool.ID, StartedAt: at})
}

// taskOfNotification 按 task_id 找任务：进程按自己的 id，子代理按引擎的 agent id。
func taskOfNotification(info *SessionInfo, data map[string]any) *Task {
	taskID := str(data["task_id"])
	agentID := str(data["agent_id"])
	if agentID == "" {
		agentID = taskID
	}
	if taskID == "" && agentID == "" {
		return nil
	}
	if data["task_type"] == "process" {
		return findTask(info, func(task *Task) bool { return task.Type == "process" && task.ID == taskID })
	}
	return findTask(info, func(task *Task) bool {
		return task.Type == "agent" && task.AgentID != "" && (task.AgentID == taskID || task.AgentID == agentID)
	})
}

// applyTaskNotification：就绪匹配只标记 ready，终态写状态、退出码和结束时间。
func applyTaskNotification(info *SessionInfo, data map[string]any, at int64) *Task {
	task := taskOfNotification(info, data)
	if task == nil {
		return nil
	}
	status := str(data["status"])
	if status == "matched" {
		ready := true
		task.Ready = &ready
		return task
	}
	if status != "completed" && status != "error" && status != "stopped" {
		return task
	}
	if task.Status == "running" {
		task.Status = status
		finished := at
		task.FinishedAt = &finished
	}
	if code, ok := num(data["exit_code"]); ok {
		exit := int64(code)
		task.ExitCode = &exit
	}
	return task
}

// stopForegroundTasks：轮次结束时前台子代理随轮次一起结束。
func stopForegroundTasks(info *SessionInfo, at int64) bool {
	changed := false
	if info.Tasks == nil {
		return false
	}
	for i := range *info.Tasks {
		task := &(*info.Tasks)[i]
		if task.Type != "agent" || task.Background || task.Status != "running" {
			continue
		}
		task.Status = "stopped"
		finished := at
		task.FinishedAt = &finished
		changed = true
	}
	return changed
}

// stopAllTasks：引擎退出或运行时重启后，运行中的任务一律标为已停止。
func stopAllTasks(info *SessionInfo, at int64) bool {
	changed := false
	if info.Tasks == nil {
		return false
	}
	for i := range *info.Tasks {
		task := &(*info.Tasks)[i]
		if task.Status != "running" {
			continue
		}
		task.Status = "stopped"
		finished := at
		task.FinishedAt = &finished
		changed = true
	}
	return changed
}
