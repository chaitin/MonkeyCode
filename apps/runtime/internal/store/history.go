// [INPUT]: 依赖会话投影、回放读取登记、记录边界与游标编码。
// [OUTPUT]: 按真实轮次返回独立交付事实；提供历史分页、稳定消息编号定位和大纲读取，附带同一快照的会话元信息。
// [POS]: 锁内固定会话修订和回放前缀，锁外读取历史。大纲和旧回答结束记录按会话复用。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/chaitin/MonkeyAI/runtime/internal/text"
	"path/filepath"
	"strings"
	"sync"
)

type historyCursor struct {
	Session    string `json:"session"`
	Generation string `json:"generation"`
	Offset     int64  `json:"offset"`
	Pending    string `json:"pending,omitempty"`
}

// [before,end) 是已查过的连续字节区间，只保存其中正常结束的轮次。
type forkStopIndex struct {
	mu                  sync.Mutex
	generation          string
	before, end, lowest int64
	complete            map[int64]bool
}

func (x *forkStopIndex) resolve(path, id string, end, lastSeq int64, legacy map[int64][]*Message) error {
	x.mu.Lock()
	defer x.mu.Unlock()
	if x.complete == nil {
		x.before, x.end, x.lowest = end, end, lastSeq+1
		x.complete = make(map[int64]bool)
	}
	record := func(l Line) (int64, error) {
		e, err := decodeEvent(l.Raw)
		if err != nil {
			return 0, err
		}
		msg := e.parsed()
		if msg.Method == "turn/stopped" && (msg.Params["session_id"] == nil || msg.Params["session_id"] == id) && (msg.Params["stop_reason"] == "complete" || msg.Params["stop_reason"] == "end_turn") {
			x.complete[e.Seq] = true
		}
		return e.Seq, nil
	}
	if end > x.end {
		_, err := readLinesUntil(path, x.end, end, func(l Line) error {
			_, err := record(l)
			if err == nil {
				x.end = l.End
			}
			return err
		})
		if err != nil {
			return err
		}
	}
	for seq := range legacy {
		lastSeq = min(lastSeq, seq)
	}
	if lastSeq < x.lowest && x.before > 0 {
		err := readLinesReverse(path, x.before, reverseOptions{}, func(l Line) error {
			seq, err := record(l)
			if err != nil {
				return err
			}
			x.before, x.lowest = l.Start, seq
			if seq <= lastSeq {
				return errStop
			}
			return nil
		})
		if err != nil {
			return err
		}
	}
	for seq, group := range legacy {
		for _, m := range group {
			m.ForkBlocked = !x.complete[seq]
		}
	}
	return nil
}

func decodeReplay(line Line) (*ReplayRecord, error) {
	var rec ReplayRecord
	if err := json.Unmarshal(line.Raw, &rec); err != nil {
		return nil, fmt.Errorf("Invalid replay record at %d: %w", line.Start, err)
	}
	if rec.Version != ReplayVersion || rec.Message == nil {
		return nil, fmt.Errorf("Invalid replay record at %d", line.Start)
	}
	for _, tool := range rec.ToolCalls {
		if tool == nil {
			return nil, fmt.Errorf("Invalid replay tool at %d", line.Start)
		}
	}
	return &rec, nil
}

func encodeCursor(id, generation string, offset int64) *string {
	return (historyCursor{Session: id, Generation: generation, Offset: offset}).encode()
}
func (c historyCursor) encode() *string {
	data, _ := marshal(c)
	cursor := base64.RawURLEncoding.EncodeToString(data)
	return &cursor
}

// PageOptions 是 _monkeyai/session/messages 的参数。
type PageOptions struct {
	StrictOlderLimit bool // Bot 老消息分页：生成中的消息也计入每页上限。
	RecentTurns      int  // 仅用于无游标的首次阅读；字节和消息数仍然有界。
	Limit            *float64
	Cursor           string
	Direction        string
	MessageID        string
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

// 调用前后均持锁，磁盘分页只读取该修订已提交的回放前缀。
func (s *Store) pageFromState(id string, st *state, options PageOptions) (*HistoryPage, error) {
	if err := loadDeliveries(st); err != nil {
		return nil, err
	}
	limit := 50
	if options.Limit != nil {
		limit = int(*options.Limit)
		if limit < 2 && !(options.StrictOlderLimit && limit == 1) {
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
	var pendingAnchor string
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
		pendingAnchor = cursor.Pending
		if pendingAnchor != "" && (!options.StrictOlderLimit || direction != "older") {
			return nil, errors.New("Invalid pending history cursor")
		}
	}
	replay := filepath.Join(st.path, "replay.jsonl")
	replayBytes, eventBytes, seq := st.replayBytes, st.eventBytes, st.viewSeq
	events := filepath.Join(st.path, "events.jsonl")
	if st.forkStops == nil || st.forkStops.generation != generation {
		st.forkStops = &forkStopIndex{generation: generation}
	}
	stops, lastSeq := st.forkStops, st.lastSeq
	info, deliveries := st.info.Clone(), st.deliveries
	var pendingMessages []*Message
	pendingTools := map[string]*ToolCall{}
	if st.pending != nil && (options.Cursor == "" || direction == "newer" || pendingAnchor != "") {
		for _, m := range st.pending.messages {
			pendingMessages = append(pendingMessages, cloneMessage(m))
		}
		for id, tool := range st.pending.toolCalls {
			copied := *tool
			pendingTools[id] = &copied
		}
	}
	finishRead := s.beginHistoryRead(id)
	defer finishRead()
	if options.MessageID != "" {
		if options.Cursor != "" {
			return nil, errors.New("Message lookup cannot use a cursor")
		}
		foundPending := false
		for _, message := range pendingMessages {
			if message.ID == options.MessageID {
				foundPending = true
				break
			}
		}
		if foundPending {
			direction = "older"
			boundary = replayBytes
		} else {
			found := false
			err := readLinesReverse(replay, replayBytes, reverseOptions{}, func(line Line) error {
				rec, err := decodeReplay(line)
				if err != nil {
					return err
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
	// 旧回放未区分正常完成和输出超限；只查本页缺少判定的回答，共用一次日志读取。
	legacy := map[int64][]*Message{}
	observe := func(r *ReplayRecord) {
		m := r.Message
		if m.Role == "assistant" && m.EndedAt != nil && !r.ForkStopKnown && !m.Forkable && !m.ForkBlocked {
			legacy[r.ToSeq] = append(legacy[r.ToSeq], m)
		}
	}
	includePending := func() {
		messages = append(messages, pendingMessages...)
		for key, tool := range pendingTools {
			tools[key] = tool
		}
	}
	result := func(older, newer *string) (*HistoryPage, error) {
		if len(legacy) > 0 {
			if err := stops.resolve(events, id, eventBytes, lastSeq, legacy); err != nil {
				return nil, err
			}
		}
		return &HistoryPage{Deliveries: pageDeliveries(deliveries, messages), Session: info, EventSeq: seq, Messages: messages, ToolCalls: tools, OlderCursor: older, NewerCursor: newer}, nil
	}
	if direction == "older" {
		latest := options.Cursor == ""
		if pendingAnchor != "" {
			found := false
			for i, m := range pendingMessages {
				if m.ID == pendingAnchor {
					pendingMessages = pendingMessages[:i+1]
					found = true
					break
				}
			}
			if !found {
				// 两次请求之间轮次可能已经结束；从当时的回放末尾定位同一条消息。
				pendingMessages = nil
				_, err := readLinesUntil(replay, boundary, replayBytes, func(line Line) error {
					r, e := decodeReplay(line)
					if e != nil {
						return e
					}
					if r.Message.ID == pendingAnchor {
						boundary = line.End
						found = true
						return errStop
					}
					return nil
				})
				if err != nil && !errors.Is(err, errStop) {
					return nil, err
				}
				if !found {
					return nil, errors.New("Expired pending history cursor")
				}
			}
		}
		if latest || pendingAnchor != "" {
			if options.StrictOlderLimit && len(pendingMessages) > limit {
				start := len(pendingMessages) - limit
				next := historyCursor{Session: id, Generation: generation, Offset: boundary, Pending: pendingMessages[start-1].ID}
				pendingMessages = pendingMessages[start:]
				includePending()
				return result(next.encode(), nil)
			}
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
			rec, err := decodeReplay(line)
			if err != nil {
				return err
			}
			messages = append([]*Message{rec.Message}, messages...)
			observe(rec)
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
		return result(older, newer)
	}
	if boundary > 0 && boundary < replayBytes && !isRecordBoundary(replay, boundary) {
		return nil, errors.New("History cursor is not a record boundary")
	}
	offset := boundary
	var bytesUsed int64
	if boundary < replayBytes {
		_, err := readLinesUntil(replay, boundary, replayBytes, func(line Line) error {
			if len(messages) >= limit {
				return errStop
			}
			size := line.End - line.Start
			if len(messages) > 0 && bytesUsed+size > maxPageBytes {
				return errStop
			}
			rec, err := decodeReplay(line)
			if err != nil {
				return err
			}
			messages = append(messages, rec.Message)
			observe(rec)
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
	latest := offset >= replayBytes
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
	return result(older, newer)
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
	if index == nil || index.generation != generation {
		index = &outlineIndex{generation: generation}
		st.outline = index
	}
	path, end, seq := filepath.Join(st.path, "replay.jsonl"), st.replayBytes, st.viewSeq
	var pending []OutlineEntry
	if st.pending != nil {
		for _, m := range st.pending.messages {
			if m.Role == "user" {
				pending = append(pending, outlineEntryOf(m))
			}
		}
	}
	finishRead := s.beginHistoryRead(id)
	defer finishRead()
	index.mu.Lock()
	defer index.mu.Unlock()
	if index.bytes < end {
		_, err := readLinesUntil(path, index.bytes, end, func(line Line) error {
			rec, err := decodeReplay(line)
			if err != nil {
				return err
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
		if entry.start >= end {
			break
		}
		item := entry.OutlineEntry
		item.Cursor = encodeCursor(id, generation, entry.start)
		entries = append(entries, item)
	}
	return &Outline{EventSeq: seq, Entries: append(entries, pending...)}, nil
}
