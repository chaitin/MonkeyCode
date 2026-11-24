// 首次阅读可以返回非权威的原文摘录；只有常规历史页才能用于事件同步。
package store

import (
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"

	"github.com/google/uuid"
)

const openingMetaBytes = 512 << 10
const openingReplayBytes = 4 << 20

// OpeningPage 的第二个返回值表示仅可把 Messages 的文字用作预览。
// 不排队等待其他会话的全量重建，也不在这里启动不受客户端生命周期控制的 goroutine。
func (s *Store) OpeningPage(id string, options PageOptions) (*HistoryPage, bool, error) {
	dir, err := s.path(id)
	if err != nil {
		return nil, false, err
	}
	if s.mu.TryLock() {
		page, ready, err := func() (*HistoryPage, bool, error) {
			defer s.mu.Unlock()
			st := s.cache[id]
			if st == nil {
				info, err := os.Stat(filepath.Join(dir, "meta.json"))
				if err != nil || !info.Mode().IsRegular() || info.Size() > openingMetaBytes {
					return nil, false, nil
				}
				plan, err := s.plan(id)
				if err != nil || plan == nil || !plan.valid || plan.eventSize != *plan.saved.EventsOffset {
					return nil, false, nil
				}
				st, err = s.load(plan)
				if err != nil {
					return nil, true, err
				}
			}
			page, err := s.pageFromState(id, st, options)
			return page, true, err
		}()
		if ready {
			return page, false, err
		}
	}
	if _, err = os.Stat(dir); errors.Is(err, os.ErrNotExist) {
		return nil, false, nil
	}
	return &HistoryPage{Session: &SessionInfo{ID: id}, Messages: openingText(dir, id)}, true, nil
}

// meta、事件和回放可能在无锁读取期间被追加或原子替换；整组文件前后必须稳定。
func openingText(dir, id string) []*Message {
	paths := [3]string{filepath.Join(dir, "meta.json"), filepath.Join(dir, "events.jsonl"), filepath.Join(dir, "replay.jsonl")}
	var before [3]os.FileInfo
	for i, path := range paths {
		info, err := os.Lstat(path)
		if err != nil || !info.Mode().IsRegular() {
			return nil
		}
		before[i] = info
	}
	if before[0].Size() > openingMetaBytes {
		return nil
	}
	f, err := os.Open(paths[0])
	if err != nil {
		return nil
	}
	data, err := io.ReadAll(io.LimitReader(f, openingMetaBytes+1))
	f.Close()
	var m struct {
		checkpoint
		ID     string
		Status string
	}
	if err != nil || int64(len(data)) != before[0].Size() || json.Unmarshal(data, &m) != nil {
		return nil
	}
	if m.ID != id || m.Engine != "ohmyagent" || m.EngineSessionID != id {
		return nil
	}
	// 第 8、10、11 版与当前版本使用相同的问答原文；预览不依赖名称索引。
	if !slices.Contains([]int{8, 10, 11, SchemaVersion}, m.SchemaVersion) || m.ReplayVersion != ReplayVersion || uuid.Validate(m.ReplayGeneration) != nil {
		return nil
	}
	if m.MessageCount <= 0 || m.LastEventSeq <= 0 || m.LastEventSeq != m.ReplayAppliedSeq ||
		m.EventsOffset <= 0 || m.EventsOffset != before[1].Size() || m.ReplayBytes <= 0 || m.ReplayBytes != before[2].Size() {
		return nil
	}
	switch m.Status {
	case "idle", "interrupted", "error":
	default:
		return nil
	}
	lastOK := false
	err = readLinesReverse(paths[1], m.EventsOffset, reverseOptions{limited: true, maxBytes: 64 << 10}, func(l Line) error {
		var e Event
		if json.Unmarshal(l.Raw, &e) == nil && e.Seq == m.LastEventSeq {
			_, lastOK = e.validatedMethod()
		}
		return errStop
	})
	if err != nil || !lastOK {
		return nil
	}
	var messages []*Message
	seen := map[string]bool{}
	turns := 0
	var newerFrom, newerTo int64
	err = readLinesReverse(paths[2], m.ReplayBytes, reverseOptions{limited: true, maxBytes: openingReplayBytes}, func(l Line) error {
		// 刻意不解码工具、思考详情、附件或可交互状态。
		var r struct {
			Version int
			From    int64 `json:"from_seq"`
			To      int64 `json:"to_seq"`
			Message struct {
				ID, Role string
				Origin   *struct{ Type string }
				Parts    []struct{ Type, Text string }
			}
		}
		if json.Unmarshal(l.Raw, &r) != nil || r.Version != ReplayVersion ||
			r.From <= 0 || r.To < r.From || r.To > m.ReplayAppliedSeq || newerTo != 0 && (r.To > newerTo || r.From > newerFrom) ||
			r.Message.ID == "" || len(r.Message.ID) > 256 || seen[r.Message.ID] || int64(len(seen)) >= m.MessageCount {
			return errors.New("invalid preview record")
		}
		seen[r.Message.ID] = true
		newerFrom, newerTo = r.From, r.To
		switch r.Message.Role {
		case "user", "assistant":
		default:
			return errors.New("invalid preview role")
		}
		msg := &Message{ID: r.Message.ID, Role: r.Message.Role}
		for _, p := range r.Message.Parts {
			if p.Type == "text" && p.Text != "" {
				v := p.Text
				msg.Parts = []Part{{Type: "text", Text: &v}}
			}
		}
		if len(msg.Parts) > 0 {
			messages = append(messages, msg)
		}
		if r.Message.Role == "user" && (r.Message.Origin == nil || r.Message.Origin.Type != "steer") {
			turns++
		}
		if turns == 2 || len(seen) == 20 {
			return errStop
		}
		return nil
	})
	if err != nil {
		return nil
	}
	for i, path := range paths {
		now, err := os.Lstat(path)
		if err != nil || !os.SameFile(before[i], now) || before[i].Size() != now.Size() || !before[i].ModTime().Equal(now.ModTime()) {
			return nil
		}
	}
	slices.Reverse(messages)
	return messages
}
