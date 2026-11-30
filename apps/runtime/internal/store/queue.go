// [INPUT]: 依赖会话存储锁、JSON 编码、队列文件和兼容旧原生事件的日志解码。
// [OUTPUT]: 提供队列及单段/多段引用快照的写入与恢复，以及活动消息、画布输入引用、工具和标题查询。
// [POS]: 会话队列的持久边界，首次加载识别遗留的提交占位。标题查询在共享锁外倒读原始日志。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"

	"github.com/google/uuid"
)

// 待发送列表 queue.json：独立加载，历史与列表不读取它的正文；首次加载是本次 runtime 的恢复边界。

var attachmentPath = regexp.MustCompile(`^\.monkeyai/uploads/attachment-[A-Za-z0-9_-]+/[^\s/\\]+$`)

type QueuedAttachment struct {
	FileSelection     *SourceSelection   `json:"fileSelection,omitempty"`
	BrowserAnnotation *BrowserAnnotation `json:"browserAnnotation,omitempty"`
	Name              string             `json:"name"`
	Path              string             `json:"path"`
	IsImage           bool               `json:"isImage"`
	CanvasNodeID      string             `json:"canvasNodeId,omitempty"`
}

type CanvasNodeRef struct {
	ID       string `json:"id"`
	Title    string `json:"title"`
	NodeType string `json:"nodeType"`
}

type QueueSteer struct {
	InputSHA256 string `json:"inputSha256,omitempty"`
	State       string `json:"state"`
	Order       int64  `json:"order"`
}

type QueuedMessage struct {
	ID          string             `json:"id"`
	Text        string             `json:"text"`
	Attachments []QueuedAttachment `json:"attachments"`
	CanvasNodes []CanvasNodeRef    `json:"canvasNodes,omitempty"`
	Steer       *QueueSteer        `json:"steer,omitempty"`
	Quote       *MessageQuote      `json:"quote,omitempty"`
	Quotes      []*MessageQuote    `json:"quotes,omitempty"`
}

type SessionQueue struct {
	Paused        bool            `json:"paused"`
	Messages      []QueuedMessage `json:"messages"`
	DispatchingID string          `json:"dispatchingId,omitempty"`
}

// Clone 深拷贝。
func (q SessionQueue) Clone() SessionQueue {
	data, _ := json.Marshal(q)
	var out SessionQueue
	_ = json.Unmarshal(data, &out)
	if out.Messages == nil {
		out.Messages = []QueuedMessage{}
	}
	for i := range out.Messages {
		if out.Messages[i].Attachments == nil {
			out.Messages[i].Attachments = []QueuedAttachment{}
		}
	}
	return out
}

func validQueue(raw json.RawMessage) (*SessionQueue, error) {
	var probe struct {
		Paused        any               `json:"paused"`
		Messages      []json.RawMessage `json:"messages"`
		DispatchingID *string           `json:"dispatchingId"`
	}
	bad := errors.New("待发送列表文件已损坏")
	if err := json.Unmarshal(raw, &probe); err != nil {
		return nil, bad
	}
	paused, ok := probe.Paused.(bool)
	if !ok || probe.Messages == nil {
		return nil, bad
	}
	queue := &SessionQueue{Paused: paused, Messages: []QueuedMessage{}}
	ids := map[string]bool{}
	for _, item := range probe.Messages {
		var m struct {
			ID          any               `json:"id"`
			Text        any               `json:"text"`
			Attachments []json.RawMessage `json:"attachments"`
			CanvasNodes []CanvasNodeRef   `json:"canvasNodes"`
			Quote       json.RawMessage   `json:"quote"`
			Quotes      json.RawMessage   `json:"quotes"`
			Steer       *struct {
				InputSHA256 string `json:"inputSha256"`
				State       any    `json:"state"`
				Order       any    `json:"order"`
			} `json:"steer"`
		}
		if err := json.Unmarshal(item, &m); err != nil {
			return nil, bad
		}
		id, ok := m.ID.(string)
		if !ok || !sessionID.MatchString(id) || ids[id] {
			return nil, bad
		}
		text, ok := m.Text.(string)
		if !ok || m.Attachments == nil {
			return nil, bad
		}
		ids[id] = true
		quote, quotes, err := ParseMessageQuoteFields(m.Quote, m.Quotes)
		if err != nil {
			return nil, bad
		}
		message := QueuedMessage{ID: id, Text: text, Attachments: []QueuedAttachment{}, CanvasNodes: m.CanvasNodes, Quote: quote, Quotes: quotes}
		for _, rawFile := range m.Attachments {
			var file struct {
				FileSelection     *SourceSelection `json:"fileSelection"`
				Name              any              `json:"name"`
				IsImage           any              `json:"isImage"`
				Path              any              `json:"path"`
				CanvasNodeID      any              `json:"canvasNodeId"`
				BrowserAnnotation json.RawMessage  `json:"browserAnnotation"`
			}
			if err := json.Unmarshal(rawFile, &file); err != nil {
				return nil, bad
			}
			name, ok1 := file.Name.(string)
			isImage, ok2 := file.IsImage.(bool)
			path, ok3 := file.Path.(string)
			if !ok1 || !ok2 || !ok3 || !attachmentPath.MatchString(path) || len(path) >= 3 && path[len(path)-3:] == "/.." {
				return nil, bad
			}
			attachment := QueuedAttachment{Name: name, Path: path, IsImage: isImage, FileSelection: file.FileSelection}
			if len(file.BrowserAnnotation) > 0 {
				annotation, err := ParseBrowserAnnotation(file.BrowserAnnotation)
				if err != nil || !isImage {
					return nil, bad
				}
				attachment.BrowserAnnotation = annotation
			}
			if node, ok := file.CanvasNodeID.(string); ok {
				attachment.CanvasNodeID = node
			}
			message.Attachments = append(message.Attachments, attachment)
		}
		if m.Steer != nil {
			state, ok := m.Steer.State.(string)
			order, okOrder := m.Steer.Order.(float64)
			if !ok || (state != "pending" && state != "unconfirmed") || !okOrder || order < 0 || order != float64(int64(order)) {
				return nil, bad
			}
			message.Steer = &QueueSteer{State: state, Order: int64(order), InputSHA256: m.Steer.InputSHA256}
		}
		queue.Messages = append(queue.Messages, message)
	}
	if probe.DispatchingID != nil {
		if !ids[*probe.DispatchingID] {
			return nil, bad
		}
		queue.DispatchingID = *probe.DispatchingID
	}
	return queue, nil
}

// Queue 读会话的待发送列表；首次加载时有未发送的消息就暂停，待确认的 steer 标成未确认。
func (s *Store) Queue(id string) (SessionQueue, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.queueLocked(id)
}

func (s *Store) queueLocked(id string) (SessionQueue, error) {
	st, err := s.state(id)
	if err != nil {
		return SessionQueue{}, err
	}
	if st == nil {
		return SessionQueue{}, errors.New("Session not found")
	}
	if st.queue != nil {
		return st.queue.Clone(), nil
	}
	path := filepath.Join(st.path, "queue.json")
	queue := SessionQueue{Paused: false, Messages: []QueuedMessage{}}
	if data, err := os.ReadFile(path); err == nil {
		parsed, err := validQueue(data)
		if err != nil {
			return SessionQueue{}, err
		}
		queue = *parsed
		pendingSteer := false
		for _, message := range queue.Messages {
			if message.Steer != nil && message.Steer.State == "pending" {
				pendingSteer = true
			}
		}
		if (!queue.Paused && len(queue.Messages) > 0) || pendingSteer {
			next := queue.Clone()
			next.Paused = true
			for i := range next.Messages {
				if next.Messages[i].Steer != nil {
					next.Messages[i].Steer.State = "unconfirmed"
				}
			}
			return s.setQueueLocked(st, id, next)
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return SessionQueue{}, err
	}
	copied := queue.Clone()
	st.queue = &copied
	return queue.Clone(), nil
}

// SetQueue 写回待发送列表。
func (s *Store) SetQueue(id string, queue SessionQueue) (SessionQueue, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.state(id)
	if err != nil {
		return SessionQueue{}, err
	}
	if st == nil {
		return SessionQueue{}, errors.New("Session not found")
	}
	return s.setQueueLocked(st, id, queue)
}

func (s *Store) setQueueLocked(st *state, id string, queue SessionQueue) (SessionQueue, error) {
	next := queue.Clone()
	path := filepath.Join(st.path, "queue.json")
	// 序号先预留；发布队列文件之后不再执行可能失败的 meta 写入，避免调用方回收已提交附件
	st.viewSeq++
	st.dirty = true
	s.flushLocked(id)
	data, err := marshal(next)
	if err != nil {
		return SessionQueue{}, err
	}
	temporary := fmt.Sprintf("%s.%s.tmp", path, uuid.NewString())
	defer os.Remove(temporary)
	if err := os.WriteFile(temporary, append(data, '\n'), 0o600); err != nil {
		return SessionQueue{}, err
	}
	if err := syncFile(temporary); err != nil {
		return SessionQueue{}, err
	}
	if err := os.Rename(temporary, path); err != nil {
		return SessionQueue{}, err
	}
	stored := next.Clone()
	st.queue = &stored
	return next.Clone(), nil
}

// HasPending 判断会话有没有进行中的轮次投影。
func (s *Store) HasPending(id string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	st, _ := s.state(id)
	return st != nil && st.pending != nil
}

// ActiveMessage 是进行中轮次的最后一条消息。
func (s *Store) ActiveMessage(id string) *Message {
	s.mu.Lock()
	defer s.mu.Unlock()
	st, _ := s.state(id)
	if st == nil || st.pending == nil || len(st.pending.messages) == 0 {
		return nil
	}
	return cloneMessage(st.pending.last())
}

// UserMessage 是进行中轮次最近的一条用户消息。
func (s *Store) UserMessage(id string) *Message {
	s.mu.Lock()
	defer s.mu.Unlock()
	st, _ := s.state(id)
	if st == nil || st.pending == nil {
		return nil
	}
	for i := len(st.pending.messages) - 1; i >= 0; i-- {
		if st.pending.messages[i].Role == "user" {
			return cloneMessage(st.pending.messages[i])
		}
	}
	return nil
}

// InputSelection 从当前轮次最近的用户消息读取画布引用，不复制正文或工具记录。
// 插话只有消费事件才进入消息投影；排队、仅 ACK 和拒收均不改变引用。
// nil 表示没有活动轮次；空切片表示本轮明确没有画布引用。
func (s *Store) InputSelection(id string) ([]string, error) {
	input, err := s.ActiveHandoffInput(id)
	if input == nil {
		return nil, err
	}
	return input.NodeIDs, nil
}

// 仅继承输入引用，不复制消息、不保存客户端连接或工具权限。
type HandoffInput struct {
	NodeIDs        []string `json:"nodeIds"`
	QueueMessageID string   `json:"queueMessageId,omitempty"`
}

func (s *Store) ActiveHandoffInput(id string) (*HandoffInput, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.state(id)
	if err != nil {
		return nil, err
	}
	if st == nil || st.pending == nil {
		return nil, nil
	}
	input := &HandoffInput{NodeIDs: []string{}}
	if inherited := st.pending.handoffInput; inherited != nil {
		input.NodeIDs = slices.Clone(inherited.NodeIDs)
		input.QueueMessageID = inherited.QueueMessageID
	}
	var last *Message
	for _, message := range st.pending.messages {
		if message.Role != "user" {
			continue
		}
		if last == nil && message.Origin == nil && st.info.Parent == nil {
			input.QueueMessageID = message.QueueMessageID
		}
		last = message
	}
	if last != nil {
		// 已消费的插话可以明确清空选区，但不能夺取原窗口的展示资格。
		input.NodeIDs = []string{}
		for _, part := range last.Parts {
			if part.Type == "canvas_node" {
				input.NodeIDs = append(input.NodeIDs, part.ID)
			}
		}
	}
	return input, nil
}

// PendingTool 是进行中轮次里的一次工具调用。
func (s *Store) PendingTool(id, toolCallID string) *ToolCall {
	s.mu.Lock()
	defer s.mu.Unlock()
	st, _ := s.state(id)
	if st == nil || st.pending == nil {
		return nil
	}
	tool, ok := st.pending.toolCalls[toolCallID]
	if !ok {
		return nil
	}
	copied := *tool
	return &copied
}

func cloneMessage(m *Message) *Message {
	data, _ := marshal(m)
	var out Message
	_ = json.Unmarshal(data, &out)
	if out.Parts == nil {
		out.Parts = []Part{}
	}
	return &out
}

// GeneratedTitle 从事件日志找回自动标题：最近一次引擎摘要，没有就用首条输入。
func (s *Store) GeneratedTitle(id string) (title, source string, ok bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	st, _ := s.state(id)
	if st == nil {
		return "", "", false
	}
	path := filepath.Join(st.path, "events.jsonl")
	end := st.eventBytes
	info := SessionInfo{ID: id, Cwd: st.info.Cwd}
	finishRead := s.beginHistoryRead(id)
	defer finishRead()
	return titleFromEvents(&info, func(yield func(*Event) bool) {
		_ = readLinesReverse(path, end, reverseOptions{}, func(line Line) error {
			event, err := decodeEvent(line.Raw)
			if err != nil {
				return err
			}
			if !yield(event) {
				return errStop
			}
			return nil
		})
	})
}
