// [INPUT]: 依赖会话投影、历史记录文件和游标编码。
// [OUTPUT]: 按真实轮次返回独立交付事实；提供历史分页、稳定消息编号定位和大纲读取，附带同一快照的会话元信息。
// [POS]: Store 的历史查询边界，不写入业务配置。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"github.com/chaitin/MonkeyAI/runtime/internal/text"
	"path/filepath"
	"strings"
)

type historyCursor struct {
	Session    string `json:"session"`
	Generation string `json:"generation"`
	Offset     int64  `json:"offset"`
}

func encodeCursor(id, generation string, offset int64) *string {
	data, _ := marshal(historyCursor{Session: id, Generation: generation, Offset: offset})
	cursor := base64.RawURLEncoding.EncodeToString(data)
	return &cursor
}

// PageOptions 是 _monkeyai/session/messages 的参数。
type PageOptions struct {
	RecentTurns int // 仅用于无游标的首次阅读；字节和消息数仍然有界。
	Limit       *float64
	Cursor      string
	Direction   string
	MessageID   string
}

// Page 读一页历史。游标是 replay 里的记录边界（字节位置）：older 从边界往回读，newer 从边界往后读。
func (s *Store) Page(id string, options PageOptions) (*HistoryPage, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.state(id)
	if err != nil {
		return nil, err
	}
	if st == nil {
		return nil, errors.New("Session not found")
	}
	return s.pageFromState(id, st, options)
}

// 调用方持锁，首屏和普通分页共用同一份权威投影。
func (s *Store) pageFromState(id string, st *state, options PageOptions) (*HistoryPage, error) {
	if err := loadDeliveries(st); err != nil {
		return nil, err
	}
	limit := 50
	if options.Limit != nil {
		limit = int(*options.Limit)
		if limit < 2 {
			limit = 2
		}
		if limit > 200 {
			limit = 200
		}
	}
	direction := options.Direction
	if direction == "" {
		direction = "older"
	}
	if direction != "older" && direction != "newer" {
		return nil, errors.New("Invalid history direction")
	}
	generation := st.checkpoint.ReplayGeneration
	boundary := st.replayBytes
	if options.Cursor != "" {
		data, err := base64.RawURLEncoding.DecodeString(options.Cursor)
		var cursor historyCursor
		if err != nil || json.Unmarshal(data, &cursor) != nil {
			return nil, errors.New("Invalid history cursor")
		}
		if cursor.Session != id || cursor.Generation != generation || cursor.Offset < 0 || cursor.Offset > st.replayBytes {
			return nil, errors.New("Invalid or expired history cursor")
		}
		boundary = cursor.Offset
	}
	replay := filepath.Join(st.path, "replay.jsonl")
	if options.MessageID != "" {
		if options.Cursor != "" {
			return nil, errors.New("Message lookup cannot use a cursor")
		}
		foundPending := false
		if st.pending != nil {
			for _, message := range st.pending.messages {
				if message.ID == options.MessageID {
					foundPending = true
					break
				}
			}
		}
		if foundPending {
			direction = "older"
			boundary = st.replayBytes
		} else {
			found := false
			err := readLinesReverse(replay, st.replayBytes, reverseOptions{}, func(line Line) error {
				var rec ReplayRecord
				if err := json.Unmarshal(line.Raw, &rec); err != nil {
					return err
				}
				if rec.Version != ReplayVersion || rec.Message == nil {
					return errors.New("Invalid replay record")
				}
				if rec.Message.ID == options.MessageID {
					boundary = line.Start
					found = true
					return errStop
				}
				return nil
			})
			if err != nil && !errors.Is(err, errStop) {
				return nil, err
			}
			if !found {
				return nil, errors.New("Source message not found")
			}
			direction = "newer"
		}
	}
	messages := []*Message{}
	tools := map[string]*ToolCall{}
	includePending := func() {
		if st.pending == nil {
			return
		}
		for _, m := range st.pending.messages {
			copied := *m
			// 占位的回复还没有内容：拷出来的 parts 必须是 []，append 到 nil 上得到的 nil 会变成 null，客户端对它直接 .some/.at
			copied.Parts = append([]Part{}, m.Parts...)
			if m.Origin != nil {
				origin := *m.Origin
				copied.Origin = &origin
			}
			messages = append(messages, &copied)
		}
		for key, tool := range st.pending.toolCalls {
			copied := *tool
			tools[key] = &copied
		}
	}
	result := func(older, newer *string) *HistoryPage {
		return &HistoryPage{Deliveries: pageDeliveries(st, messages), Session: st.info.Clone(), EventSeq: st.viewSeq, Messages: messages, ToolCalls: tools, OlderCursor: older, NewerCursor: newer}
	}
	if direction == "older" {
		latest := options.Cursor == ""
		if latest {
			includePending()
		}
		turns := 0
		countStart := func(m *Message) {
			if m.Role == "user" && (m.Origin == nil || m.Origin.Type != "steer") {
				turns++
			}
		}
		for _, m := range messages {
			countStart(m)
		}
		encoded, _ := marshal([]any{messages, tools})
		bytesUsed := int64(len(encoded))
		offset := boundary
		remaining := maxPageBytes - bytesUsed
		if remaining < 0 {
			remaining = 0
		}
		err := readLinesReverse(replay, offset, reverseOptions{maxBytes: remaining, limited: true, allowOversizedFirst: len(messages) == 0}, func(line Line) error {
			if !(len(messages) < limit && (len(messages) == 0 || bytesUsed < maxPageBytes)) {
				return errStop
			}
			size := line.End - line.Start
			if len(messages) > 0 && bytesUsed+size > maxPageBytes {
				return errStop
			}
			var rec ReplayRecord
			if err := json.Unmarshal(line.Raw, &rec); err != nil {
				return err
			}
			if rec.Version != ReplayVersion {
				return errors.New("Invalid replay version")
			}
			messages = append([]*Message{rec.Message}, messages...)
			for key, tool := range rec.ToolCalls {
				if _, exists := tools[key]; !exists {
					tools[key] = tool
				}
			}
			bytesUsed += size
			offset = line.Start
			countStart(rec.Message)
			if options.RecentTurns > 0 && turns >= options.RecentTurns {
				return errStop
			}
			return nil
		})
		if err != nil {
			return nil, err
		}
		var older, newer *string
		if offset > 0 {
			older = encodeCursor(id, generation, offset)
		}
		if !latest {
			newer = encodeCursor(id, generation, boundary)
		}
		return result(older, newer), nil
	}
	if boundary > 0 && boundary < st.replayBytes && !isRecordBoundary(replay, boundary) {
		return nil, errors.New("History cursor is not a record boundary")
	}
	offset := boundary
	var bytesUsed int64
	if boundary < st.replayBytes {
		_, err := readLines(replay, boundary, func(line Line) error {
			if len(messages) >= limit {
				return errStop
			}
			if line.End > st.replayBytes {
				return errStop
			}
			size := line.End - line.Start
			if len(messages) > 0 && bytesUsed+size > maxPageBytes {
				return errStop
			}
			var rec ReplayRecord
			if err := json.Unmarshal(line.Raw, &rec); err != nil {
				return err
			}
			if rec.Version != ReplayVersion {
				return errors.New("Invalid replay version")
			}
			messages = append(messages, rec.Message)
			for key, tool := range rec.ToolCalls {
				if _, exists := tools[key]; !exists {
					tools[key] = tool
				}
			}
			bytesUsed += size
			offset = line.End
			return nil
		})
		if err != nil && !errors.Is(err, errStop) {
			return nil, err
		}
	}
	latest := offset >= st.replayBytes
	if latest {
		includePending()
	}
	var older, newer *string
	if boundary > 0 {
		older = encodeCursor(id, generation, boundary)
	}
	if !latest {
		newer = encodeCursor(id, generation, offset)
	}
	return result(older, newer), nil
}

func outlineEntryOf(message *Message) OutlineEntry {
	var texts []string
	attachments := 0
	for _, part := range message.Parts {
		if part.Type == "text" && part.Text != nil {
			texts = append(texts, *part.Text)
		}
		if part.Type == "file" {
			attachments++
		}
	}
	return OutlineEntry{ID: message.ID, At: message.At, Text: text.TruncateCodePoints(text.CollapseWhitespace(strings.Join(texts, " ")), OutlineTextChars), Attachments: attachments}
}

// Outline 是整个会话的用户轮次；索引按 replay 增量维护。
func (s *Store) Outline(id string) (*Outline, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.state(id)
	if err != nil {
		return nil, err
	}
	if st == nil {
		return nil, errors.New("Session not found")
	}
	generation := st.checkpoint.ReplayGeneration
	index := st.outline
	if index == nil || index.generation != generation || index.bytes > st.replayBytes {
		index = &outlineIndex{generation: generation}
		st.outline = index
	}
	if index.bytes < st.replayBytes {
		_, err := readLines(filepath.Join(st.path, "replay.jsonl"), index.bytes, func(line Line) error {
			if line.End > st.replayBytes {
				return errStop
			}
			var rec ReplayRecord
			if err := json.Unmarshal(line.Raw, &rec); err != nil {
				return err
			}
			if rec.Version != ReplayVersion {
				return errors.New("Invalid replay version")
			}
			if rec.Message.Role == "user" {
				index.entries = append(index.entries, outlineIndexEntry{OutlineEntry: outlineEntryOf(rec.Message), start: line.Start})
			}
			index.bytes = line.End
			return nil
		})
		if err != nil && !errors.Is(err, errStop) {
			return nil, err
		}
	}
	entries := make([]OutlineEntry, 0, len(index.entries))
	for _, entry := range index.entries {
		item := entry.OutlineEntry
		item.Cursor = encodeCursor(id, generation, entry.start)
		entries = append(entries, item)
	}
	if st.pending != nil {
		for _, m := range st.pending.messages {
			if m.Role == "user" {
				entries = append(entries, outlineEntryOf(m))
			}
		}
	}
	return &Outline{EventSeq: st.viewSeq, Entries: entries}, nil
}
