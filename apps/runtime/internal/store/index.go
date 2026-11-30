// [INPUT]: 依赖已发布的会话快照、原子元数据读取、活动时间恢复与工作目录迁移。
// [OUTPUT]: 提供含后台命令与子代理的独立运行标记、当前专家身份、配置版本和卡片预览的会话列表，置顶优先，其余按最近活动排序。 列表附带精简目标状态。
// [POS]: 列表、父子关系与删除预检直接读取元数据，历史重建独立于这些查询。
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

	"github.com/chaitin/MonkeyAI/runtime/internal/atomicfile"
	"github.com/chaitin/MonkeyAI/runtime/internal/text"
)

// Metadata 返回已发布或已持久化的会话信息。父子关系、上报登记和删除预检无需投影历史。
func (s *Store) Metadata(id string) (*SessionInfo, error) {
	if cached, _ := s.CachedSnapshot(id); cached != nil {
		return cached, nil
	}
	dir, err := s.path(id)
	if err != nil {
		return nil, err
	}
	info, _, err := s.readMetadata(dir, id)
	if errors.Is(err, os.ErrNotExist) {
		if _, statErr := os.Stat(dir); errors.Is(statErr, os.ErrNotExist) {
			return nil, nil
		}
	}
	return info, err
}

func (s *Store) readMetadata(dir, id string) (*SessionInfo, []byte, error) {
	data, err := atomicfile.ReadFile(filepath.Join(dir, "meta.json"))
	if err != nil {
		return nil, nil, err
	}
	var info SessionInfo
	if json.Unmarshal(data, &info) != nil || info.ID != id || info.Cwd == "" || (info.CreatedAt == "" && info.UpdatedAt == "") {
		return nil, nil, errors.New("Session metadata is missing or invalid")
	}
	info.normalize()
	relocateDefaultWorkspace(&info, s.profileDir)
	return &info, data, nil
}

// summary 读一个会话的列表摘要；不为列表加载事件历史。
func (s *Store) summary(id string) *Summary {
	s.mu.Lock()
	if cached := s.cache[id]; cached != nil {
		summary := sessionSummary(cached.info, true)
		s.mu.Unlock()
		return summary
	}
	_, failed := s.failures[id]
	skipActivity := s.loading[id] != nil || failed
	s.mu.Unlock()
	path := filepath.Join(s.dir, id)
	saved, data, err := s.readMetadata(path, id)
	if err != nil {
		s.onError(id, err)
		return nil
	}
	var meta savedMeta
	if !skipActivity && json.Unmarshal(data, &meta) == nil {
		s.restoreActivityAt(path, &meta, listActivityBytes)
		saved.UpdatedAt = meta.UpdatedAt
	}
	if saved.UpdatedAt == "" {
		saved.UpdatedAt = saved.CreatedAt
	}
	if saved.Status == "" {
		saved.Status = "created"
	}
	summary := sessionSummary(saved, false)
	if summary.Card == nil && saved.Parent == nil {
		summary.Card = legacyCard(filepath.Join(path, "replay.jsonl"))
	}
	return summary
}

func sessionSummary(info *SessionInfo, isCached bool) *Summary {
	status := info.Status
	if !isCached && status == "running" {
		status = "interrupted"
	}
	tasks := info.TaskSummary()
	return &Summary{
		ID: info.ID, Card: info.Card, ExpertID: info.ExpertID, ConfigurationRevision: info.ConfigurationRevision,
		Cwd: info.Cwd, IsDefaultWorkspace: info.IsDefaultWorkspace, ProjectID: info.ProjectID,
		Title: info.Title, TitleSource: info.TitleSource, Status: status,
		AgentsRunning: isCached && tasks.AgentsRunning, ProcessesRunning: isCached && tasks.ProcessesRunning,
		GoalSummary: info.GoalSummary(), CreatedAt: info.CreatedAt, UpdatedAt: info.UpdatedAt, ReadAt: info.ReadAt,
		Pinned: info.Pinned, ArchivedAt: info.ArchivedAt, Parent: info.Parent, Agent: info.Agent, Capabilities: info.Capabilities,
	}
}

// List 列出全部会话：置顶的在前，其余按最近活动；归档的不过滤，客户端自己分区。
func (s *Store) List() []*Summary {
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
