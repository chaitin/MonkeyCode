package store

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
)

// ForkBoundary resolves the answer server-side; client-provided cursors are never trusted.
type ForkAnchor struct {
	Completed int64
	At        int64
	Digest    string
}

func (s *Store) ForkBoundary(id, answer string) (int64, int64, error) {
	end, cursor, _, err := s.ResolveChatFork(id, answer)
	return end, cursor, err
}
func (s *Store) ResolveChatFork(id, answer string) (int64, int64, ForkAnchor, error) {
	var anchor ForkAnchor
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.state(id)
	if err != nil {
		return 0, 0, anchor, err
	}
	if st == nil {
		return 0, 0, anchor, errors.New("fork_source_missing")
	}
	var end, cursor int64
	dir, replayBytes, eventBytes := st.path, st.replayBytes, st.eventBytes
	release := s.beginHistoryRead(id)
	defer release()
	err = readLinesReverse(filepath.Join(dir, "replay.jsonl"), replayBytes, reverseOptions{}, func(l Line) error {
		r, e := decodeReplay(l)
		if e != nil {
			return e
		}
		if r.Message.ID == answer && r.Message.Role == "assistant" && r.Message.EndedAt != nil {
			end = r.ToSeq
			return errStop
		}
		return nil
	})
	if err != nil {
		return 0, 0, anchor, err
	}
	if end > 0 {
		err = readLinesReverse(filepath.Join(dir, "events.jsonl"), eventBytes, reverseOptions{}, func(l Line) error {
			ev, e := decodeEvent(l.Raw)
			if e != nil {
				return e
			}
			if ev.Seq > end {
				return nil
			}
			m := ev.parsed()
			if ev.Seq == end && m.Method == "turn/stopped" && (m.Params["session_id"] == id || m.Params["session_id"] == nil) && (m.Params["stop_reason"] == "complete" || m.Params["stop_reason"] == "end_turn") {
				anchor.At = parseMillis(ev.At) / 1000
				if n, ok := num(m.Params["fork_cursor"]); ok {
					cursor = int64(n)
				}
			}
			return errStop
		})
	}
	if err != nil {
		return 0, 0, anchor, err
	}
	if anchor.At <= 0 {
		return 0, 0, anchor, errors.New("fork_boundary_unavailable")
	}
	// Earlier steer segments share ToSeq; only the final assistant row owns the boundary.
	var final string
	err = readLinesReverse(filepath.Join(dir, "replay.jsonl"), replayBytes, reverseOptions{}, func(l Line) error {
		r, e := decodeReplay(l)
		if e != nil {
			return e
		}
		if r.ToSeq > end {
			return nil
		}
		if r.ToSeq == end && r.Message.Role == "assistant" {
			final = r.Message.ID
			var text strings.Builder
			for _, part := range r.Message.Parts {
				if part.Type == "tool_call" {
					text.Reset()
				}
				if part.Type == "text" && part.Text != nil {
					text.WriteString(*part.Text)
				}
			}
			if text.Len() > 0 {
				anchor.Digest = fmt.Sprintf("%x", sha256.Sum256([]byte(text.String())))
			}
		}
		return errStop
	})
	if err != nil || final != answer {
		return 0, 0, anchor, errors.New("fork_boundary_unavailable")
	}
	if cursor <= 0 {
		var full string
		_, err = readEvents(filepath.Join(dir, "events.jsonl"), 0, 0, func(_ Line, e *Event) error {
			m := e.parsed()
			if m.Method == "event/stream" && m.Params["type"] == "model_done" {
				full, _ = record(m.Params["data"])["text"].(string)
			}
			if m.Method == "turn/stopped" && (m.Params["stop_reason"] == "complete" || m.Params["stop_reason"] == "end_turn") {
				anchor.Completed++
				if e.Seq == end && full != "" {
					anchor.Digest = fmt.Sprintf("%x", sha256.Sum256([]byte(full)))
				}
				full = ""
			}
			if e.Seq == end {
				return errStop
			}
			return nil
		})
		if err != nil && !errors.Is(err, errStop) {
			return 0, 0, anchor, err
		}
		if anchor.Digest == "" {
			return 0, 0, anchor, errors.New("fork_boundary_unavailable")
		}
	}
	return end, cursor, anchor, nil
}

// Re-project recorded events without sending any request to the engine or tools.
func (s *Store) ImportForkHistory(source, target string, end int64) error {
	s.mu.Lock()
	st, e := s.state(source)
	if e != nil || st == nil {
		s.mu.Unlock()
		return errors.New("fork_source_missing")
	}
	path := filepath.Join(st.path, "events.jsonl")
	release := s.beginHistoryRead(source)
	defer func() { release(); s.mu.Unlock() }()
	var reached bool
	_, e = readEvents(path, 0, 0, func(_ Line, ev *Event) error {
		var wire map[string]json.RawMessage
		if e := json.Unmarshal(ev.Message, &wire); e != nil {
			return e
		}
		var params map[string]json.RawMessage
		if raw := wire["params"]; raw != nil && json.Unmarshal(raw, &params) == nil && params != nil {
			if _, ok := params["session_id"]; ok {
				params["session_id"], _ = json.Marshal(target)
			}
			delete(params, "fork_cursor")
			wire["params"], _ = json.Marshal(params)
		}
		msg, err := json.Marshal(wire)
		if err != nil {
			return err
		}
		_, err = s.Record(target, EventInput{Direction: ev.Direction, Message: msg, RequestMethod: ev.RequestMethod, At: ev.At, InputSnapshot: ev.InputSnapshot, HandoffInput: ev.HandoffInput, QueueMessageID: ev.QueueMessageID})
		if err != nil {
			return err
		}
		if ev.Seq == end {
			reached = true
			return errStop
		}
		return nil
	})
	if e != nil && !errors.Is(e, errStop) {
		return e
	}
	if !reached {
		return errors.New("fork_history_incomplete")
	}
	return nil
}
