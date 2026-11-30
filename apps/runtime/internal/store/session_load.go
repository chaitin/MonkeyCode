// [INPUT]: 依赖会话检查点、损坏后核验回放的恢复入口及打开文件的身份。
// [OUTPUT]: 合并同一会话的加载，核对日志是否到达已提交位置，缓存损坏并协调回放读写。
// [POS]: 共享锁保护缓存发布。磁盘重建只等待本会话正在使用旧回放的读者。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
)

type invalidRecord struct {
	message string
	offset  int64
	length  int
	digest  [sha256.Size]byte
}

const maxRecordSample = 256 << 10

// 重试时只复核坏行的有界前缀，覆盖保留修改时间的原位修复。
// 其他位置的修改由文件身份、长度、修改时间或显式释放缓存识别。
func badRecord(reason string, offset int64, raw []byte) invalidRecord {
	if len(raw) < maxRecordSample {
		raw = append(raw[:len(raw):len(raw)], '\n')
	}
	return sampledRecord(reason, offset, raw)
}

func sampledRecord(reason string, offset int64, raw []byte) invalidRecord {
	sample := raw[:min(len(raw), maxRecordSample)]
	return invalidRecord{fmt.Sprintf("%s at %d", reason, offset), offset, len(sample), sha256.Sum256(sample)}
}

func (e invalidRecord) Error() string { return e.message }

func (e invalidRecord) matches(path string) bool {
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()
	sample := make([]byte, e.length)
	_, err = f.ReadAt(sample, e.offset)
	return err == nil && sha256.Sum256(sample) == e.digest
}

type sessionLoad struct {
	done chan struct{}
	err  error
}

type historyReaders struct {
	count int
	done  chan struct{}
}

// 调用时持有 mu。读取已提交前缀时可继续追加；返回的函数重新持锁。
func (s *Store) beginHistoryRead(id string) func() {
	r := s.readers[id]
	if r == nil {
		r = &historyReaders{done: make(chan struct{})}
		s.readers[id] = r
	}
	r.count++
	s.mu.Unlock()
	return func() {
		s.mu.Lock()
		r.count--
		if r.count == 0 {
			delete(s.readers, id)
			close(r.done)
		}
	}
}

// 调用方持锁，且该会话未缓存、无其他写者。先登记再等旧读者，期间新读者等待加载结果。
func (s *Store) beginFileChange(id string) func(error) {
	active := &sessionLoad{done: make(chan struct{})}
	s.loading[id] = active
	readers := s.readers[id]
	s.mu.Unlock()
	if readers != nil {
		<-readers.done
	}
	return func(err error) {
		s.mu.Lock()
		delete(s.loading, id)
		active.err = err
		close(active.done)
	}
}

type loadFiles [3]os.FileInfo

func sessionFiles(dir string) (loadFiles, bool) {
	var files loadFiles
	for i, name := range []string{"meta.json", "events.jsonl", "replay.jsonl"} {
		f, err := os.Open(filepath.Join(dir, name))
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return files, false
		}
		// Windows 按路径 Stat 会推迟读取文件 ID，替换后再比较可能得到新文件的 ID。
		files[i], err = f.Stat()
		f.Close()
		if err != nil {
			return files, false
		}
	}
	return files, true
}

func (a loadFiles) same(b loadFiles) bool {
	for i, x := range a {
		y := b[i]
		if x == nil || y == nil {
			if x != y {
				return false
			}
			continue
		}
		if x.Size() != y.Size() || !x.ModTime().Equal(y.ModTime()) || !os.SameFile(x, y) {
			return false
		}
	}
	return true
}

type loadFailure struct {
	files loadFiles
	err   invalidRecord
}

// 调用方持有 mu。等待期间同一会话的加载可以完成，其他会话也可以继续读写。
func (s *Store) waitForLoad(id string) {
	for s.loading[id] != nil {
		done := s.loading[id].done
		s.mu.Unlock()
		<-done
		s.mu.Lock()
	}
}

func (s *Store) state(id string) (*state, error) {
	for {
		if st := s.cache[id]; st != nil {
			return st, nil
		}
		active := s.loading[id]
		if active == nil {
			break
		}
		s.mu.Unlock()
		<-active.done
		s.mu.Lock()
		if active.err != nil {
			return nil, active.err
		}
	}
	dir, err := s.path(id)
	if err != nil {
		return nil, err
	}
	return s.loadLocked(id, dir, false)
}

// 调用前后均持有 mu。首屏仅在检查点已追平时发布状态，其他情况交给只读预览。
func (s *Store) loadLocked(id, dir string, opening bool) (st *state, err error) {
	failure, failed := s.failures[id]
	finish := s.beginFileChange(id)
	var files loadFiles
	var known bool
	var plan *loadPlan
	defer func() {
		var invalid invalidRecord
		cacheFailure := known && errors.As(err, &invalid)
		// 有效检查点的增量重放可能先追加完整轮次，再遇到坏行。记住本次写入后的回放信息。
		if cacheFailure && plan != nil && plan.valid {
			after, ok := sessionFiles(dir)
			cacheFailure = ok && files[2] != nil && after[2] != nil && os.SameFile(files[2], after[2])
			files[2] = after[2]
		}
		finish(err)
		delete(s.failures, id)
		if st != nil {
			s.cache[id] = st
		}
		if cacheFailure {
			s.failures[id] = loadFailure{files, invalid}
		}
	}()
	files, known = sessionFiles(dir)
	if failed && known && failure.files.same(files) && failure.err.matches(filepath.Join(dir, "events.jsonl")) {
		return nil, failure.err
	}
	if opening {
		meta := files[0]
		if !known || meta == nil || !meta.Mode().IsRegular() || meta.Size() > openingMetaBytes {
			return nil, nil
		}
	}
	plan, err = s.plan(id)
	if opening && (err != nil || plan == nil || !plan.valid || plan.eventSize != *plan.saved.EventsOffset) {
		return nil, nil
	}
	if err != nil || plan == nil {
		return nil, err
	}
	return s.load(plan, files)
}

// CachedLive 只取已发布的实例，供管理器在索引锁内登记，不触发磁盘恢复。
func (s *Store) CachedLive(id string) *SessionInfo {
	s.mu.Lock()
	defer s.mu.Unlock()
	if st := s.cache[id]; st != nil {
		return st.info
	}
	return nil
}

type loadPlan struct {
	id        string
	path      string
	eventPath string
	eventSize int64
	replay    string
	saved     *savedMeta
	valid     bool
	// relocated：检查点完好，只是工作目录随数据目录搬了家；重放只为按新目录重建投影，会话信息仍以 meta 为准
	relocated bool
	// rebased：这次加载修正了工作目录；重放完把当时的最后序号记为这次搬家记录的区间终点
	rebased bool
}

// 只有完整事件的字节位置和序号都落后时，才能判定已提交的日志缺失。
func (p *loadPlan) checkEventEnd(end, lastSeq int64) error {
	if end >= deref(p.saved.EventsOffset) || lastSeq >= deref(p.saved.ReplayAppliedSeq) {
		return nil
	}
	file, err := os.Open(p.eventPath)
	if err != nil {
		return err
	}
	defer file.Close()
	// 残行可能没有换行，也可能已经被截空。按磁盘原样采样，供下次重试识别原位修复。
	sample, err := io.ReadAll(io.NewSectionReader(file, end, maxRecordSample))
	if err != nil {
		return err
	}
	return sampledRecord("Session event log ends before its committed checkpoint", end, sample)
}

func (s *Store) plan(id string) (*loadPlan, error) {
	path, err := s.path(id)
	if err != nil {
		return nil, err
	}
	if !exists(path) {
		return nil, nil
	}
	eventPath := filepath.Join(path, "events.jsonl")
	if !exists(eventPath) {
		return nil, errors.New("Session event log is missing")
	}
	data, err := os.ReadFile(filepath.Join(path, "meta.json"))
	if err != nil {
		return nil, errors.New("Session metadata is missing or invalid")
	}
	var saved savedMeta
	if err := json.Unmarshal(data, &saved); err != nil {
		return nil, errors.New("Session metadata is missing or invalid")
	}
	if saved.ID != id || saved.Cwd == "" || saved.CreatedAt == "" {
		return nil, errors.New("Invalid session metadata")
	}
	replay := filepath.Join(path, "replay.jsonl")
	eventSize, err := fileSize(eventPath)
	if err != nil {
		return nil, err
	}
	replaySize, replayErr := fileSize(replay)
	valid := saved.SchemaVersion != nil && *saved.SchemaVersion == SchemaVersion &&
		saved.ReplayVersion != nil && *saved.ReplayVersion == ReplayVersion &&
		saved.ReplayGeneration != nil &&
		saved.EventsOffset != nil && *saved.EventsOffset >= 0 && *saved.EventsOffset <= eventSize &&
		saved.ReplayBytes != nil && *saved.ReplayBytes >= 0 &&
		replayErr == nil && replaySize >= *saved.ReplayBytes &&
		saved.ReplayAppliedSeq != nil && *saved.ReplayAppliedSeq >= 0 &&
		saved.MessageCount != nil && *saved.MessageCount >= 0
	// 附件地址和文件改动按工作目录算出，搬家后从事件日志整份重建投影，新 meta 随加载写回。
	// 以前各次搬家的区间原样保留，事件只按它当时所在的工作目录换算
	relocated := relocateDefaultWorkspace(&saved.SessionInfo, s.profileDir)
	return &loadPlan{id: id, path: path, eventPath: eventPath, eventSize: eventSize, replay: replay, saved: &saved, valid: valid && !relocated, relocated: valid && relocated, rebased: relocated}, nil
}
