// [INPUT]: 依赖兼容旧原生事件的日志解码、meta 检查点及 JSONL 倒读和尾部边界定位。
// [OUTPUT]: 统一活动时间规则，恢复被旧版会话销毁事件覆盖的 updatedAt。
// [POS]: 列表在固定字节预算内校正时间，打开会话时可核对完整检查点。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"fmt"
	"path/filepath"
	"time"
)

const listActivityBytes = 256 << 10

// updatesActivity 排除资源释放；真实请求、回复和轮次状态仍沿用原有活动时间语义。
func updatesActivity(method string) bool {
	return method != "session/destroy"
}

// restoreActivityAt 只在日志能证明时间来自销毁事件时修正；日志读取或校验失败则保留摘要并上报。
func (s *Store) restoreActivityAt(path string, saved *savedMeta, maxBytes int64) bool {
	at, err := savedActivityAt(filepath.Join(path, "events.jsonl"), saved, maxBytes)
	if err != nil {
		s.onError(saved.ID, fmt.Errorf("Restore session activity time: %w", err))
		return false
	}
	if at == saved.UpdatedAt {
		return false
	}
	saved.UpdatedAt = at
	return true
}

// savedActivityAt 通常只倒读末尾的销毁请求、回执及前一条活动。
// 未完成轮次的检查点落后于 meta：从文件末尾跳过未完成尾行，再按 last_event_seq 限定摘要范围。
func savedActivityAt(path string, saved *savedMeta, maxBytes int64) (string, error) {
	if saved.LastEventSeq == nil || *saved.LastEventSeq <= 0 || saved.ReplayAppliedSeq == nil ||
		*saved.ReplayAppliedSeq < 0 || *saved.ReplayAppliedSeq > *saved.LastEventSeq ||
		saved.EventsOffset == nil || *saved.EventsOffset < 0 || saved.CreatedAt == "" {
		return saved.UpdatedAt, nil
	}
	before := *saved.EventsOffset
	options := reverseOptions{maxBytes: maxBytes, limited: maxBytes > 0}
	if *saved.ReplayAppliedSeq != *saved.LastEventSeq {
		var err error
		before, err = fileSize(path)
		if err != nil {
			return "", err
		}
		options.skipPartialTail = true
	}
	expected := *saved.LastEventSeq
	var at string
	err := readLinesReverse(path, before, options, func(line Line) error {
		event, err := decodeEvent(line.Raw)
		if err != nil {
			return fmt.Errorf("Invalid session event sequence at %d", line.Start)
		}
		method, valid := event.validatedMethod()
		if !valid {
			return fmt.Errorf("Invalid session event sequence at %d", line.Start)
		}
		// 日志可能已追加，但 meta 尚未提交；新事件由正常恢复流程投影。
		if expected == *saved.LastEventSeq && event.Seq > expected {
			return nil
		}
		if event.Seq != expected {
			return fmt.Errorf("Invalid session event sequence at %d", line.Start)
		}
		expected--
		activity := updatesActivity(method)
		if event.Seq == *saved.LastEventSeq && (activity || event.At != saved.UpdatedAt) {
			at = saved.UpdatedAt
			return errStop
		}
		if activity {
			at = event.At
			return errStop
		}
		if expected == 0 {
			if _, err := time.Parse(time.RFC3339Nano, saved.CreatedAt); err != nil {
				return fmt.Errorf("Invalid session creation time: %w", err)
			}
			at = saved.CreatedAt
		}
		return nil
	})
	if err == nil && at == "" {
		if options.limited && before > maxBytes {
			return saved.UpdatedAt, nil
		}
		err = fmt.Errorf("Missing session event sequence %d", expected)
	}
	return at, err
}
