// [INPUT]: 会话与本轮已确认的用户消息编号。
// [OUTPUT]: 返回该轮仍在执行或已落盘的终态；旧回放优先核实对应的结束事件。
// [POS]: 不从工具成败、正文或其他轮次推断定时运行结果。
package store

import (
	"path/filepath"
	"strconv"
	"strings"
)

func (s *Store) TurnOutcome(id, anchor string) (string, error) {
	seq, err := strconv.ParseInt(strings.TrimPrefix(anchor, "u-turn-"), 10, 64)
	if seq < 1 || err != nil || anchor != "u-turn-"+strconv.FormatInt(seq, 10) {
		return "", nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.state(id)
	if err != nil || st == nil || st.lastSeq < seq {
		return "", err
	}
	if st.pending != nil && st.pending.from == seq {
		for _, m := range st.pending.messages {
			if m.Role == "user" && m.ID == anchor {
				return "running", nil
			}
		}
		return "", nil
	}
	if st.replayBytes == 0 {
		return "", nil
	}
	dir, replayEnd, eventEnd := st.path, st.replayBytes, st.eventBytes
	lastSeq, status, pending := st.lastSeq, st.info.Status, st.pending != nil
	finishRead := s.beginHistoryRead(id)
	defer finishRead()
	var end int64
	var outcome string
	err = readLinesReverse(filepath.Join(dir, "replay.jsonl"), replayEnd, reverseOptions{}, func(line Line) error {
		rec, err := decodeReplay(line)
		if err != nil {
			return err
		}
		if rec.FromSeq < seq {
			return errStop
		}
		if rec.FromSeq == seq && rec.Message.Role == "user" && rec.Message.ID == anchor {
			end, outcome = rec.ToSeq, rec.TurnStatus
			return errStop
		}
		return nil
	})
	if err != nil || outcome != "" || end == 0 {
		return outcome, err
	}
	// 旧回放无状态字段。只在精确的轮末取停止事件；绝不借下一轮的终态。
	err = readLinesReverse(filepath.Join(dir, "events.jsonl"), eventEnd, reverseOptions{}, func(line Line) error {
		e, err := decodeEvent(line.Raw)
		if err != nil {
			return err
		}
		if e.Seq > end {
			return nil
		}
		m := e.parsed()
		if e.Seq == end && e.Direction == "in" && e.method(m) == "turn/stopped" && (m.Params["session_id"] == id || m.Params["session_id"] == nil) {
			switch m.Params["stop_reason"] {
			case "interrupted":
				outcome = "interrupted"
			case "error":
				outcome = "error"
			case "complete", "end_turn", "max_turns":
				outcome = "idle"
			}
		}
		return errStop
	})
	// 旧设备重启或退出引擎时可能只在会话元信息记下中断，没有引擎停止事件。
	if err == nil && outcome == "" && !pending && end == lastSeq && (status == "interrupted" || status == "error") {
		outcome = status
	}
	return outcome, err
}
