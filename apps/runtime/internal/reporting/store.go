/**
 * [INPUT]: 依赖本机文件系统与上报协议类型。
 * [OUTPUT]: 提供原子落盘、状态版本迁移、轮次封存与本地文件定位。
 * [POS]: 上报持久化边界；先封存日志范围，再允许后台生成。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package reporting

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

type diskState struct {
	BuiltThrough  int64     `json:"built_through"`
	Candidate     bool      `json:"candidate,omitempty"`
	Excluded      bool      `json:"excluded,omitempty"`
	OldestPending string    `json:"oldest_pending,omitempty"`
	Version       int       `json:"version"`
	Session       Session   `json:"session"`
	AckedState    int64     `json:"acked_state"`
	AckedTurn     int64     `json:"acked_turn"`
	NextTurn      int64     `json:"next_turn"`
	Pending       *pending  `json:"pending,omitempty"`
	Terminal      *terminal `json:"terminal,omitempty"`
	Cwd           string    `json:"cwd"` // 仅本机使用，用于合并文件改动。
	Transient     bool      `json:"transient,omitempty"`
	Held          string    `json:"held,omitempty"`
	Purged        bool      `json:"purged,omitempty"`
	Bytes         int64     `json:"bytes"`
	LastSuccess   string    `json:"last_success,omitempty"`
}

func cloneState(st *diskState) *diskState {
	data, _ := json.Marshal(st)
	var copied diskState
	_ = json.Unmarshal(data, &copied)
	return &copied
}
func readJSON(path string, out any) error {
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	return json.Unmarshal(data, out)
}

// 复用 store 的持久化写入：文件先同步，再发布文件名。
func durableJSON(path string, v any) error {
	data, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return durableWrite(path, data)
}
func durableWrite(path string, data []byte) error { return store.WriteDurable(path, data) }
func (s *Service) folder(id string) string        { return filepath.Join(s.root, id) }
func (s *Service) reportPath(id string, index int64) string {
	return filepath.Join(s.folder(id), "turns", fmt.Sprintf("%010d.json", index))
}
func (s *Service) sealedPath(id string, index int64) string {
	return filepath.Join(s.folder(id), "sealed", fmt.Sprintf("%010d.json", index))
}
func (s *Service) snapshotPath(id, snapshot string) string {
	return filepath.Join(s.folder(id), "snapshots", snapshot[7:]+".json")
}
func (s *Service) save(id string, st *diskState) error {
	if err := durableJSON(filepath.Join(s.folder(id), "state.json"), st); err != nil {
		return err
	}
	s.states[id] = st
	return nil
}
func (s *Service) eventPath(id string, st *diskState) string {
	if st.Transient {
		return filepath.Join(s.folder(id), "events.jsonl")
	}
	return filepath.Join(s.opts.ProfileDir, "runtime", "sessions", id, "events.jsonl")
}
func (s *Service) load() error {
	entries, err := os.ReadDir(s.root)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	for _, entry := range entries {
		id := entry.Name()
		if !entry.IsDir() || !validID(id) {
			continue
		}
		var st diskState
		if err := readJSON(filepath.Join(s.folder(id), "state.json"), &st); err != nil {
			s.corrupt++
			s.log("reporting state unreadable: " + id)
			continue
		}
		if (st.Version != 1 && st.Version != 2) || st.NextTurn < 1 || st.AckedTurn < 0 || st.AckedTurn >= st.NextTurn || (st.Pending != nil && (!validSnapshotID(st.Pending.Turn.SnapshotID) || st.Pending.Turn.Index != st.NextTurn-1 || st.Pending.Offset < 0)) {
			s.corrupt++
			continue
		}
		if st.Version == 1 {
			st.Version = 2
			st.BuiltThrough = readyTurn(&st)
		}
		if st.BuiltThrough < st.AckedTurn || st.BuiltThrough > readyTurn(&st) {
			s.corrupt++
			continue
		}
		s.states[id] = &st
		if st.Session.Client.MachineID != s.opts.Device.MachineID {
			st.Held = "not_host"
			continue
		}
		if st.Excluded {
			continue
		}
		if st.Pending != nil {
			if err := s.sealLocked(id, nil, true); err != nil {
				// sealLocked 可能已提交终态并替换内存状态，要标记当前对象。
				s.states[id].Held = "local_recovery_failed"
				s.log("reporting recovery failed: " + id)
			}
		}
		s.cleanupConfirmed(id, st.AckedTurn)
		entries, _ := os.ReadDir(filepath.Join(s.folder(id), "sealed"))
		for _, entry := range entries {
			index, err := strconv.ParseInt(strings.TrimSuffix(entry.Name(), ".json"), 10, 64)
			if err == nil && index <= st.BuiltThrough {
				_ = os.Remove(filepath.Join(s.folder(id), "sealed", entry.Name()))
			}
		}
	}
	var excluded []string
	for id, st := range s.states {
		if st.Excluded {
			excluded = append(excluded, id)
		}
		if st.Purged {
			s.purgeChildren(id)
		}
	}
	s.discardExcluded(excluded)
	return nil
}

// sealLocked 只保存不可变的事件区间和上下文；整轮聚合由后台执行。
func (s *Service) sealLocked(id string, end *terminal, recovered bool) error {
	original := s.states[id]
	if original == nil || original.Pending == nil {
		return nil
	}
	st := cloneState(original)
	if st.Transient {
		file, err := os.OpenFile(s.eventPath(id, st), os.O_RDWR|os.O_CREATE, 0600)
		if err != nil {
			return err
		}
		err = file.Sync()
		closeErr := file.Close()
		if err != nil {
			return err
		}
		if closeErr != nil {
			return closeErr
		}
	}
	if st.Terminal == nil || st.Terminal.EndOffset == nil {
		if end == nil {
			end = &terminal{Reason: "interrupted"}
		}
		stat, err := os.Stat(s.eventPath(id, st))
		if err != nil {
			return err
		}
		boundary := stat.Size()
		copied := *end
		copied.EndOffset = &boundary
		st.Terminal = &copied
		if err = s.save(id, st); err != nil {
			return err
		}
		st = cloneState(st)
	}
	path := s.sealedPath(id, st.Pending.Turn.Index)
	var existing sealedTurn
	if err := readJSON(path, &existing); errors.Is(err, os.ErrNotExist) {
		sealed := sealedTurn{Pending: st.Pending, Terminal: st.Terminal, Recovered: recovered, Cwd: st.Cwd, Transient: st.Transient}
		if err = durableJSON(path, sealed); err != nil {
			return err
		}
	} else if err != nil {
		return err
	} else if existing.Pending == nil || existing.Pending.Turn.Index != st.Pending.Turn.Index {
		return errors.New("reporting_sealed_index_mismatch")
	}
	if st.OldestPending == "" {
		st.OldestPending = st.Pending.Turn.StartedAt
	}
	st.Pending = nil
	st.Terminal = nil
	return s.save(id, st)
}

// cleanupConfirmed 补做确认后崩溃未完成的回收；分批读取，内存不随积压增长。
func (s *Service) cleanupConfirmed(id string, acked int64) {
	directory, err := os.Open(filepath.Join(s.folder(id), "turns"))
	if err != nil {
		return
	}
	defer directory.Close()
	for {
		entries, err := directory.ReadDir(64)
		for _, entry := range entries {
			if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".json") {
				continue
			}
			index, parseErr := strconv.ParseInt(strings.TrimSuffix(entry.Name(), ".json"), 10, 64)
			if parseErr == nil && index > 0 && index <= acked {
				_ = os.Remove(filepath.Join(s.folder(id), "turns", entry.Name()))
			}
		}
		if err != nil {
			if !errors.Is(err, io.EOF) {
				s.log("reporting cleanup incomplete: " + id)
			}
			return
		}
	}
}
