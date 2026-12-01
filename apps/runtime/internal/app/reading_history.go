// 阅读投影只改变出站副本；搜索、旧客户端和原始会话记录不使用此投影。
package app

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"unicode/utf8"

	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

const openingBudget = 64 << 10

// 搜索页和专家详情都是 JSON 对象，只有真正的详情才需要在折叠历史中保留回执。
func expertDetailReceipt(output string) bool {
	if !strings.HasPrefix(output, "{") {
		return false
	}
	var detail struct{ ID string }
	return json.Unmarshal([]byte(output), &detail) == nil && detail.ID != ""
}

// 这些工具同时提供可见的产物、子会话或任务名称，不只是折叠日志。
func inlineCall(name string) bool {
	short := name
	if i := strings.LastIndex(name, "__"); i >= 0 {
		short = name[i+2:]
	}
	switch short {
	case "media_generate_image", "media_edit_image", "media_generate_video":
		return true
	}
	switch name {
	case "Agent", "SendMessage", "TaskCreate", "TaskUpdate":
		return true
	}
	return false
}

// 不把局部正文当成完整快照提交给客户端。超预算时先显示只读预览，再按同一入口补全。
type openingLine struct {
	ID   string `json:"id,omitempty"`
	Role string `json:"role"`
	Text string `json:"text"`
}

func openingPreview(page *store.HistoryPage) any {
	lines := []openingLine{}
	remaining := openingBudget - 1024
	for i := len(page.Messages) - 1; i >= 0 && remaining > 128 && len(lines) < 20; i-- {
		m := page.Messages[i]
		value := ""
		for j := len(m.Parts) - 1; j >= 0; j-- {
			p := m.Parts[j]
			if p.Type == "text" && p.Text != nil && *p.Text != "" {
				value = *p.Text
				break
			}
		}
		if value == "" {
			continue
		}
		// 单个原文字节在 JSON 中最多转义为六个字节；在 UTF-8 边界裁切。
		n := min(len(value), min(8192, (remaining-64)/6))
		for n > 0 && n < len(value) && !utf8.RuneStart(value[n]) {
			n--
		}
		if n == 0 {
			break
		}
		l := openingLine{Role: m.Role, Text: value[:n]}
		if len(m.ID) <= 256 {
			l.ID = m.ID
		}
		b, _ := json.Marshal(l)
		if len(b)+1 > remaining {
			break
		}
		remaining -= len(b) + 1
		lines = append(lines, l)
	}
	for i, j := 0, len(lines)-1; i < j; i, j = i+1, j-1 {
		lines[i], lines[j] = lines[j], lines[i]
	}
	return map[string]any{"session": map[string]string{"id": page.Session.ID}, "readingPreview": lines}
}

func readingHistory(ctx context.Context, source *store.HistoryPage, mode, messageID string, expanded any) (any, error) {
	opened := map[string]bool{}
	if list, ok := expanded.([]any); ok && len(list) <= 100 {
		for _, v := range list {
			if id, ok := v.(string); ok {
				opened[id] = true
			}
		}
	}
	page := *source
	page.ReadingPage = true
	page.Messages = []*store.Message{}
	page.ToolCalls = map[string]*store.ToolCall{}
	for i, original := range source.Messages {
		if mode == "steps" && original.ID != messageID {
			continue
		}
		m := *original
		lastText := -1
		fold := mode != "steps" && !opened[m.ID] && m.Role == "assistant" && m.EndedAt != nil && !(i+1 < len(source.Messages) && source.Messages[i+1].Origin != nil && source.Messages[i+1].Origin.Type == "steer")
		for j, p := range m.Parts {
			switch p.Type {
			case "text":
				if p.Text != nil && strings.TrimSpace(*p.Text) != "" {
					lastText = j
				}
			case "thought", "tool_call":
				lastText = -1
			}
		}
		m.Parts = make([]store.Part, 0, len(original.Parts))
		for j, p := range original.Parts {
			tool := source.ToolCalls[p.ToolCallID]
			sources := store.SearchSourcePreview(tool)
			// 创建回执显示在消息中；角色设定与草稿全文仍留给按需读取的工具详情。
			created := tool != nil && tool.Status == "completed" && tool.Output != nil && (tool.IsError == nil || !*tool.IsError) && (tool.Name == "mcp__desktop_schedules__CronCreate" || tool.Name == "mcp__desktop_skills__ExpertCreate" || tool.Name == "mcp__desktop_skills__SkillCreate" || tool.Name == "mcp__desktop_skills__ExpertWorkflowUpdate" || (tool.Name == "mcp__desktop_skills__expertSearch" || tool.Name == "mcp__desktop_skills__ExpertFind" || tool.Name == "mcp__desktop_skills__ExpertGet") && expertDetailReceipt(*tool.Output))
			if fold && j < lastText && (p.Type == "thought" || p.Type == "text" || p.Type == "tool_call" && !created && len(sources) == 0 && (tool == nil || !inlineCall(tool.Name))) {
				m.DeferredSteps++
				continue
			}
			m.Parts = append(m.Parts, p)
			if p.Type == "tool_call" && tool != nil {
				t := *tool
				t.SearchSources = sources
				if !inlineCall(t.Name) && (t.Input != nil || t.Output != nil) {
					if t.Name == "CronList" {
						t.ScheduleList = store.ScheduleListPreview(tool)
						if list := t.ScheduleList; list != nil {
							t.ScheduleEmpty = list.Total == 0
							if len(list.Titles) > 0 {
								t.SchedulePreview = list.Titles[0]
							}
						}
					} else if source.Session != nil {
						t.SchedulePreview = store.SchedulePreview(tool, source.Session.TaskSubjects)
					}
					t.Input = nil
					if !created {
						t.Output = nil
					}
					t.DeferredDetail = true
				}
				page.ToolCalls[t.ID] = &t
			}
		}
		page.Messages = append(page.Messages, &m)
	}
	if mode == "steps" && len(page.Messages) != 1 {
		return nil, errors.New("Message no longer available")
	}
	visible := session.ClientHistory(ctx, &page)
	if mode == "open" {
		encoded, err := json.Marshal(visible)
		if err != nil {
			return nil, err
		}
		if len(encoded) > openingBudget {
			return openingPreview(&page), nil
		}
		return json.RawMessage(encoded), nil
	}
	return visible, nil
}
