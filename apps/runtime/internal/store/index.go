// [INPUT]: 依赖会话摘要、活动时间恢复、工作目录迁移与既有会话加载入口。
// [OUTPUT]: 提供含后台命令与子代理的独立运行标记、当前专家身份、配置版本和卡片预览的会话列表，置顶优先，其余按最近活动排序。 列表附带精简目标状态。
// [POS]: store 的轻量列表投影；读取时修正旧摘要，打开会话时才持久化。卡片只取首条用户输入的短正文和附件名。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"bufio"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/text"
)

// summary 读一个会话的列表摘要；meta 损坏时尝试从事件日志重建，否则跳过并上报。
func (s *Store) summary(id string) *Summary {
	cached, isCached := s.cache[id]
	var info *SessionInfo
	if isCached {
		info = cached.info
	} else {
		var saved SessionInfo
		path := filepath.Join(s.dir, id)
		if data, err := os.ReadFile(filepath.Join(path, "meta.json")); err == nil && json.Unmarshal(data, &saved) == nil && saved.ID == id && saved.Cwd != "" && saved.Status != "" && saved.UpdatedAt != "" {
			saved.normalize()
			var meta savedMeta
			if json.Unmarshal(data, &meta) == nil {
				s.restoreActivityAt(path, &meta)
				saved.UpdatedAt = meta.UpdatedAt
			}
			// 列表只修正内存里的时间和路径；写回 meta 与重建投影等会话真正被打开时再做。
			relocateDefaultWorkspace(&saved, s.profileDir)
			info = &saved
		} else {
			st, err := s.state(id)
			if err != nil {
				s.onError(id, err)
				return nil
			}
			if st != nil {
				info = st.info
				isCached = true
			}
		}
	}
	if info == nil {
		s.onError(id, errors.New("Session metadata is missing"))
		return nil
	}
	status := info.Status
	if !isCached && status == "running" {
		status = "interrupted"
	}
	tasks := info.TaskSummary()
	summary := &Summary{
		ID: id, Card: info.Card, ExpertID: info.ExpertID, ConfigurationRevision: info.ConfigurationRevision,
		Cwd: info.Cwd, IsDefaultWorkspace: info.IsDefaultWorkspace, ProjectID: info.ProjectID,
		Title: info.Title, TitleSource: info.TitleSource, Status: status,
		AgentsRunning: isCached && tasks.AgentsRunning, ProcessesRunning: isCached && tasks.ProcessesRunning,
		GoalSummary: info.GoalSummary(), CreatedAt: info.CreatedAt, UpdatedAt: info.UpdatedAt, ReadAt: info.ReadAt,
		Pinned: info.Pinned, ArchivedAt: info.ArchivedAt, Parent: info.Parent, Agent: info.Agent, Capabilities: info.Capabilities,
	}
	if summary.Card == nil && !isCached && info.Parent == nil {
		summary.Card = legacyCard(filepath.Join(s.dir, id, "replay.jsonl"))
	}
	return summary
}

// List 列出全部会话：置顶的在前，其余按最近活动；归档的不过滤，客户端自己分区。
func (s *Store) List() []*Summary {
	s.mu.Lock()
	defer s.mu.Unlock()
	entries, err := os.ReadDir(s.dir)
	if err != nil {
		return nil
	}
	out := []*Summary{}
	for _, entry := range entries {
		if !entry.IsDir() || !sessionID.MatchString(entry.Name()) {
			continue
		}
		if summary := s.summary(entry.Name()); summary != nil {
			out = append(out, summary)
		}
	}
	sort.SliceStable(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if a.Pinned != b.Pinned {
			return a.Pinned
		}
		return text.CompareCodePoints(b.UpdatedAt, a.UpdatedAt) < 0
	})
	return out
}

// 老任务没有预览字段：只读回放开头的完整记录，不为列表加载整段历史。
func legacyCard(path string) *CardPreview {
	f, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer f.Close()
	const limit = 256 << 10
	reader := bufio.NewReader(io.LimitReader(f, limit))
	for {
		line, err := reader.ReadBytes('\n')
		if err != nil {
			return nil
		}
		var row struct {
			Version int
			Message *Message
		}
		if json.Unmarshal(line, &row) != nil || row.Version != ReplayVersion || row.Message == nil {
			return nil
		}
		if row.Message.Role == "user" && row.Message.Origin == nil {
			return messageCard(row.Message)
		}
	}
}

func messageCard(message *Message) *CardPreview {
	card := &CardPreview{}
	// 目标正文和后台唤醒内容不进入侧栏广播。
	if strings.HasPrefix(message.ID, "u-goal-") || message.Origin != nil {
		return card
	}
	add := func(name string) {
		if name != "" && len(card.Attachments) < 4 {
			card.Attachments = append(card.Attachments, text.TruncateCodePoints(name, 80))
		}
	}
	for _, part := range message.Parts {
		switch part.Type {
		case "text":
			if card.Text == "" && part.Text != nil {
				card.Text = cardText(*part.Text)
			}
		case "file":
			if part.CanvasNodeID == "" {
				add(part.Name)
			}
		case "canvas_node":
			add(part.Title)
		}
	}
	for _, quote := range append([]*MessageQuote{message.Quote}, message.Quotes...) {
		if quote != nil {
			for _, file := range quote.Attachments {
				add(file.Name)
			}
		}
	}
	return card
}

func cardText(value string) string {
	for _, marker := range []string{"\n\n本次设计偏好：", "\n\n设计偏好：", "\n\nDesign preferences: "} {
		if at := strings.Index(value, marker); at >= 0 {
			value = value[:at]
		}
	}
	value = text.CollapseWhitespace(strings.TrimSpace(value))
	if strings.HasPrefix(value, "已选择设计风格") || strings.HasPrefix(value, "Selected design style") {
		return ""
	}
	return text.TruncateCodePoints(value, 160)
}
