/**
 * [INPUT]: 依赖本机事件日志、投影与原子文件写入。
 * [OUTPUT]: 提供会话存取、历史投影及持久化游标；读取时修正随数据目录搬家的普通对话工作目录。
 * [POS]: 会话存储入口；上报队列不进入 meta.json。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package store

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/chaitin/MonkeyAI/runtime/internal/text"
)

// 会话目录：meta.json（会话摘要、资源选择与投影检查点）、events.jsonl（原始引擎消息）、replay.jsonl（可重建的 UI 历史）。
// 写入顺序为先追加原始消息、再更新投影、最后原子替换 meta；检查点无效时从原始消息顺序重建投影。

var sessionID = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$`)

// OutlineTextChars 是大纲条目保留的正文开头长度。
const OutlineTextChars = 200

const maxPageBytes = 8 * 1024 * 1024

var conversationRequests = map[string]bool{"session/sendMessage": true, "session/steer": true, "session/switchMode": true, "session/setThinking": true, "session/compact": true, "session/destroy": true, "cancel": true, "permission/respond": true, "question/respond": true}

type checkpoint struct {
	SchemaVersion    int    `json:"schema_version"`
	ReplayVersion    int    `json:"replay_version"`
	Engine           string `json:"engine"`
	EngineSessionID  string `json:"engine_session_id"`
	ReplayGeneration string `json:"replay_generation"`
	LastEventSeq     int64  `json:"last_event_seq"`
	ReplayAppliedSeq int64  `json:"replay_applied_seq"`
	EventsOffset     int64  `json:"events_offset"`
	ReplayBytes      int64  `json:"replay_bytes"`
	MessageCount     int64  `json:"message_count"`
}

// metaFile 是 meta.json 的全部内容：会话信息、检查点与视图修订号。
type metaFile struct {
	SessionInfo
	checkpoint
	ViewSeq int64 `json:"view_seq"`
}

// savedMeta 是宽容读取 meta.json 的视图：检查点字段缺失或类型不对时整体当作无效。
type savedMeta struct {
	SessionInfo
	SchemaVersion    *int64  `json:"schema_version"`
	ReplayVersion    *int64  `json:"replay_version"`
	ReplayGeneration *string `json:"replay_generation"`
	LastEventSeq     *int64  `json:"last_event_seq"`
	ReplayAppliedSeq *int64  `json:"replay_applied_seq"`
	EventsOffset     *int64  `json:"events_offset"`
	ReplayBytes      *int64  `json:"replay_bytes"`
	MessageCount     *int64  `json:"message_count"`
	ViewSeq          *int64  `json:"view_seq"`
}

type outlineIndex struct {
	generation string
	bytes      int64
	entries    []outlineIndexEntry
}

type outlineIndexEntry struct {
	OutlineEntry
	start int64
}

type state struct {
	projection
	path          string
	checkpoint    checkpoint
	lastSeq       int64
	eventBytes    int64
	replayBytes   int64
	messages      int64
	viewSeq       int64
	lastAt        string
	lastMessageID string
	dirty         bool
	outline       *outlineIndex
	flushTimer    *time.Timer
	queue         *SessionQueue
}

// EventInput 是要记录的一条引擎消息。
type EventInput struct {
	Direction      string
	Message        json.RawMessage
	RequestMethod  string
	QueueMessageID string
	At             string
}

// RecordedEvent 是记录后的结果。
type RecordedEvent struct {
	EventSeq       int64
	MessageID      string
	Finished       bool
	MessageOrigins []MessageOrigin
}

type MessageOrigin struct {
	ID     string  `json:"id"`
	Origin *Origin `json:"origin"`
}

// Store 是一个 profile 下的全部会话记录。
type Store struct {
	dir string
	// profileDir 是当前 profile 目录；普通对话的工作目录在它下面，数据目录搬家后据此修正
	profileDir string
	mu         sync.Mutex
	cache      map[string]*state
	onError    func(id string, err error)
}

// NewStore 打开（必要时创建）会话目录。
func NewStore(profileDir string, onError func(id string, err error)) (*Store, error) {
	dir := filepath.Join(profileDir, "runtime", "sessions")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	if onError == nil {
		onError = func(string, error) {}
	}
	return &Store{dir: dir, profileDir: profileDir, cache: map[string]*state{}, onError: onError}, nil
}

func (s *Store) path(id string) (string, error) {
	if !sessionID.MatchString(id) {
		return "", errors.New("Invalid session id")
	}
	return filepath.Join(s.dir, id), nil
}

func (s *Store) newState(path string, info *SessionInfo) *state {
	clone := info.Clone()
	return &state{
		projection: projection{info: clone},
		path:       path,
		lastAt:     info.CreatedAt,
		dirty:      true,
		checkpoint: checkpoint{SchemaVersion: SchemaVersion, ReplayVersion: ReplayVersion, Engine: "ohmyagent", EngineSessionID: info.ID, ReplayGeneration: uuid.NewString()},
	}
}

// Create 建一个新会话目录。
func (s *Store) Create(info *SessionInfo) (*SessionInfo, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	destination, err := s.path(info.ID)
	if err != nil {
		return nil, err
	}
	if exists(destination) {
		return nil, errors.New("Session already exists")
	}
	temporary := filepath.Join(s.dir, fmt.Sprintf(".%s.%s.tmp", info.ID, uuid.NewString()))
	if err := os.Mkdir(temporary, 0o700); err != nil {
		return nil, err
	}
	defer os.RemoveAll(temporary)
	for _, name := range []string{"events.jsonl", "replay.jsonl"} {
		if err := os.WriteFile(filepath.Join(temporary, name), nil, 0o600); err != nil {
			return nil, err
		}
	}
	st := s.newState(temporary, info)
	if err := s.persist(st); err != nil {
		return nil, err
	}
	if err := os.Rename(temporary, destination); err != nil {
		return nil, err
	}
	st.path = destination
	s.cache[info.ID] = st
	return st.info.Clone(), nil
}

// Get 返回会话信息；不存在时为 nil。
func (s *Store) Get(id string) (*SessionInfo, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.state(id)
	if err != nil || st == nil {
		return nil, err
	}
	return st.info.Clone(), nil
}

// Live 返回会话信息在存储里的那一份（与 TS 的 store.get 一样共享引用）：调用方只在存储之外读它，改动经 SetState。
func (s *Store) Live(id string) (*SessionInfo, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.state(id)
	if err != nil || st == nil {
		return nil, err
	}
	return st.info, nil
}

// Prepare 打开会话前确保投影已加载（必要时重建）。
func (s *Store) Prepare(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.state(id)
	return err
}

// Sequence 是会话当前的视图修订号。
func (s *Store) Sequence(id string) int64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	st, _ := s.state(id)
	if st == nil {
		return 0
	}
	return st.viewSeq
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

func (s *Store) state(id string) (*state, error) {
	if cached, ok := s.cache[id]; ok {
		return cached, nil
	}
	plan, err := s.plan(id)
	if err != nil || plan == nil {
		return nil, err
	}
	return s.load(plan)
}

// fromCheckpoint 按 meta 里的检查点恢复状态：会话信息取 meta，事件从检查点之后接着投影。
func (s *Store) fromCheckpoint(plan *loadPlan) *state {
	saved := plan.saved
	st := s.newState(plan.path, &saved.SessionInfo)
	st.dirty = false
	st.checkpoint = checkpoint{SchemaVersion: SchemaVersion, ReplayVersion: ReplayVersion, Engine: "ohmyagent", EngineSessionID: plan.id, ReplayGeneration: *saved.ReplayGeneration, LastEventSeq: deref(saved.LastEventSeq), ReplayAppliedSeq: *saved.ReplayAppliedSeq, EventsOffset: *saved.EventsOffset, ReplayBytes: *saved.ReplayBytes, MessageCount: *saved.MessageCount}
	st.lastSeq = *saved.ReplayAppliedSeq
	st.eventBytes = *saved.EventsOffset
	st.replayBytes = *saved.ReplayBytes
	st.messages = *saved.MessageCount
	return st
}

// replayEvents 从 st.eventBytes 处起逐条投影事件日志，回放记录写进 replayPath（为空时不写）；返回最后一条完整事件的结束位置。
func (s *Store) replayEvents(st *state, eventPath, replayPath string) (int64, error) {
	completeBytes := st.eventBytes
	_, err := readLines(eventPath, st.eventBytes, func(line Line) error {
		var event Event
		if err := json.Unmarshal(line.Raw, &event); err != nil {
			return fmt.Errorf("Invalid session event sequence at %d", line.Start)
		}
		var probe struct {
			JSONRPC string `json:"jsonrpc"`
		}
		_ = json.Unmarshal(event.Message, &probe)
		if event.Version != 1 || event.Seq != st.lastSeq+1 || event.At == "" || probe.JSONRPC != "2.0" {
			return fmt.Errorf("Invalid session event sequence at %d", line.Start)
		}
		st.lastSeq = event.Seq
		st.eventBytes = line.End
		if _, err := s.project(st, &event, replayPath); err != nil {
			return err
		}
		completeBytes = line.End
		return nil
	})
	return completeBytes, err
}

// latestInfo 是没有搬家时会加载出的会话信息：meta 加上检查点之后的事件（标题、状态、错误……）。只取信息，不写回放记录。
func (s *Store) latestInfo(plan *loadPlan) (*SessionInfo, error) {
	st := s.fromCheckpoint(plan)
	if _, err := s.replayEvents(st, plan.eventPath, ""); err != nil {
		return nil, err
	}
	return st.info, nil
}

// load 从检查点或从头重放事件日志。
func (s *Store) load(plan *loadPlan) (*state, error) {
	saved := plan.saved
	rebuild := !plan.valid
	var st *state
	if plan.valid {
		st = s.fromCheckpoint(plan)
		// replay 写入完成、meta 尚未更新时发生崩溃：截掉未提交投影，再按事件重做
		if size, _ := fileSize(plan.replay); size > *saved.ReplayBytes {
			if err := os.Truncate(plan.replay, *saved.ReplayBytes); err != nil {
				return nil, err
			}
			st.dirty = true
		}
	} else {
		// 子会话整个生命周期都在一轮里（父会话收尾时才结束），重放时先按运行中累积
		initial := saved.SessionInfo.Clone()
		initial.Files = []FileChange{}
		if initial.Parent != nil {
			initial.Status = "running"
		} else {
			initial.Status = "created"
		}
		initial.UpdatedAt = initial.CreatedAt
		st = s.newState(plan.path, initial)
	}
	st.viewSeq = deref(saved.ViewSeq)
	rebuiltPath := plan.replay
	if rebuild {
		rebuiltPath = filepath.Join(plan.path, fmt.Sprintf("replay.%s.tmp", uuid.NewString()))
		if err := os.WriteFile(rebuiltPath, nil, 0o600); err != nil {
			return nil, err
		}
		defer os.Remove(rebuiltPath)
	}
	completeBytes, err := s.replayEvents(st, plan.eventPath, rebuiltPath)
	if err != nil {
		return nil, err
	}
	// 最后一条没有换行的事件尚未提交。中间的损坏记录会报错，不会跳过
	if completeBytes != plan.eventSize {
		if err := os.Truncate(plan.eventPath, completeBytes); err != nil {
			return nil, err
		}
		st.dirty = true
	}
	if rebuild {
		if err := syncFile(rebuiltPath); err != nil {
			return nil, err
		}
		if err := os.Rename(rebuiltPath, plan.replay); err != nil {
			return nil, err
		}
	}
	if plan.relocated {
		// 只有文件改动随新目录重算。标题、模式、状态等按没有搬家时的规则得出：meta 加上检查点之后的事件。
		// 从头重放得不到 meta 里那些没有事件的改动（改名、置顶……），直接取 meta 又会丢掉检查点之后才记下的标题、错误
		latest, err := s.latestInfo(plan)
		if err != nil {
			return nil, err
		}
		latest.Files = st.info.Files
		*st.info = *latest
	}
	if n := len(st.info.Relocations); plan.rebased && n > 0 && st.info.Relocations[n-1].Until == nil {
		// 这次搬走的目录到此为止；此后新记下的事件不再按它换算
		seq := st.lastSeq
		st.info.Relocations[n-1].Until = &seq
		st.dirty = true
	}
	s.cache[plan.id] = st
	// 从磁盘装入意味着引擎里的进程和子代理都不在了
	at := parseMillis(st.lastAt)
	if at == 0 {
		at = time.Now().UnixMilli()
	}
	if stopAllTasks(st.info, at) {
		st.viewSeq++
		st.dirty = true
	}
	if st.pending != nil || st.info.Status == "running" {
		// 子会话由父会话收尾，没有自己的 turn/stopped 事件：重建时以 meta 里的终态为准
		status := "interrupted"
		sameSeq := saved.LastEventSeq != nil && *saved.LastEventSeq == st.lastSeq
		if st.info.Parent != nil && sameSeq && (saved.Status == "idle" || saved.Status == "error") {
			status = saved.Status
		} else if sameSeq && saved.Status == "error" {
			status = "error"
		}
		st.info.Status = status
		if status == "error" {
			st.info.LastError = saved.LastError
		}
		if err := s.appendReplay(st, finishProjection(&st.projection, st.lastSeq, st.lastAt), plan.replay); err != nil {
			delete(s.cache, plan.id)
			return nil, err
		}
		s.checkpoint(st)
		st.viewSeq++
		st.dirty = true
	}
	if err := s.persist(st); err != nil {
		delete(s.cache, plan.id)
		return nil, err
	}
	return st, nil
}

func deref(value *int64) int64 {
	if value == nil {
		return 0
	}
	return *value
}

func (s *Store) project(st *state, event *Event, replayPath string) ([]*ReplayRecord, error) {
	st.dirty = true
	records := projectEvent(&st.projection, event)
	st.lastAt = event.At
	if st.pending != nil && len(st.pending.messages) > 0 {
		st.lastMessageID = st.pending.last().ID
	} else if len(records) > 0 {
		st.lastMessageID = records[len(records)-1].Message.ID
	}
	st.viewSeq++
	if err := s.appendReplay(st, records, replayPath); err != nil {
		return nil, err
	}
	s.checkpoint(st)
	return records, nil
}

// appendReplay 把回放记录追加到 replayPath；为空时只计数不写（只为算出会话信息的重放）。
func (s *Store) appendReplay(st *state, records []*ReplayRecord, replayPath string) error {
	for _, rec := range records {
		line, err := encodeLine(rec)
		if err != nil {
			return err
		}
		if replayPath != "" {
			if err := appendFile(replayPath, line); err != nil {
				return err
			}
		}
		st.replayBytes += int64(len(line))
		st.messages++
	}
	return nil
}

func (s *Store) checkpoint(st *state) {
	st.checkpoint.LastEventSeq = st.lastSeq
	if st.pending == nil {
		st.checkpoint.ReplayAppliedSeq = st.lastSeq
		st.checkpoint.EventsOffset = st.eventBytes
		st.checkpoint.ReplayBytes = st.replayBytes
		st.checkpoint.MessageCount = st.messages
	}
}

// Record 追加一条原始引擎消息并更新投影。
func (s *Store) Record(id string, input EventInput) (*RecordedEvent, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.state(id)
	if err != nil {
		return nil, err
	}
	if st == nil {
		return nil, errors.New("Session not found")
	}
	var view EngineMessage
	if err := json.Unmarshal(input.Message, &view); err != nil {
		return nil, errors.New("Only original engine messages may be recorded")
	}
	method := view.Method
	if method == "" {
		method = input.RequestMethod
	}
	if view.JSONRPC != "2.0" || method == "" || strings.HasPrefix(method, "_monkeyai/") || method == "session/update" || method == "session/prompt" {
		return nil, errors.New("Only original engine messages may be recorded")
	}
	if (input.Direction == "out" || view.Method == "") && !conversationRequests[method] {
		return nil, errors.New("Configuration requests are not session history")
	}
	at := input.At
	if at == "" {
		at = nowISO()
	}
	event := &Event{Version: 1, Seq: st.lastSeq + 1, At: at, Direction: input.Direction, Message: input.Message, RequestMethod: input.RequestMethod, QueueMessageID: input.QueueMessageID}
	line, err := encodeLine(event)
	if err != nil {
		return nil, err
	}
	if err := appendFile(filepath.Join(st.path, "events.jsonl"), line); err != nil {
		return nil, err
	}
	st.lastSeq = event.Seq
	st.eventBytes += int64(len(line))
	var waiting []*Message
	if st.pending != nil {
		for _, m := range st.pending.messages {
			if m.Origin != nil && m.Origin.Type == "steer" && m.Origin.State == "received" {
				waiting = append(waiting, m)
			}
		}
	}
	records, err := s.project(st, event, filepath.Join(st.path, "replay.jsonl"))
	if err != nil {
		return nil, err
	}
	var origins []MessageOrigin
	for _, m := range waiting {
		if m.Origin != nil && m.Origin.Type == "steer" && m.Origin.State != "received" {
			origins = append(origins, MessageOrigin{ID: m.ID, Origin: m.Origin})
		}
	}
	if st.pending == nil || input.Direction == "out" {
		s.flushLocked(id)
	} else if st.flushTimer == nil {
		st.flushTimer = time.AfterFunc(300*time.Millisecond, func() {
			s.mu.Lock()
			defer s.mu.Unlock()
			st.flushTimer = nil
			s.flushLocked(id)
		})
	}
	return &RecordedEvent{EventSeq: st.viewSeq, MessageID: st.lastMessageID, Finished: len(records) > 0 && st.pending == nil, MessageOrigins: origins}, nil
}

// Delete 是 SetState 补丁里"去掉这个键"的哨兵。
var Delete = &struct{ deleted bool }{true}

// StatePatch 是对会话 meta 的一次修改：键是 SessionInfo 的 JSON 字段名，值为 Delete 时去掉该键。
type StatePatch map[string]any

// SetState 修改 meta/投影，不伪造引擎事件；finish 为真时把进行中的轮次收尾进 replay。返回新的视图修订号。
func (s *Store) SetState(id string, patch StatePatch, finish bool) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.state(id)
	if err != nil {
		return 0, err
	}
	if st == nil {
		return 0, errors.New("Session not found")
	}
	if err := applyPatch(st.info, patch); err != nil {
		return 0, err
	}
	st.dirty = true
	if status, ok := patch["status"]; ok && status == "running" {
		st.info.LastError = ""
		st.info.LastErrorInTranscript = nil
	}
	if finish {
		if err := s.appendReplay(st, finishProjection(&st.projection, st.lastSeq, st.lastAt), filepath.Join(st.path, "replay.jsonl")); err != nil {
			return 0, err
		}
	}
	s.checkpoint(st)
	st.viewSeq++
	s.flushLocked(id)
	return st.viewSeq, nil
}

// applyPatch 与 Object.assign(info, patch) 一致：经 JSON 合并，Delete 去键，其余覆盖。
func applyPatch(info *SessionInfo, patch StatePatch) error {
	if len(patch) == 0 {
		return nil
	}
	data, err := json.Marshal(info)
	if err != nil {
		return err
	}
	var merged map[string]any
	if err := json.Unmarshal(data, &merged); err != nil {
		return err
	}
	for key, value := range patch {
		if value == Delete || value == nil {
			delete(merged, key)
			continue
		}
		merged[key] = value
	}
	encoded, err := json.Marshal(merged)
	if err != nil {
		return err
	}
	var next SessionInfo
	if err := json.Unmarshal(encoded, &next); err != nil {
		return err
	}
	next.normalize()
	// 只写真正变了的字段：会话记录和管理器里的实例是同一个对象，整体覆盖会把 ID、cwd 这些不变的字段也重写一遍，
	// 锁外读它们的地方（引擎调用前后取会话 id）就和任何一次状态写入构成数据竞争
	current := reflect.ValueOf(info).Elem()
	updated := reflect.ValueOf(&next).Elem()
	for i := 0; i < current.NumField(); i++ {
		if !current.Field(i).CanSet() {
			continue
		}
		if !reflect.DeepEqual(current.Field(i).Interface(), updated.Field(i).Interface()) {
			current.Field(i).Set(updated.Field(i))
		}
	}
	return nil
}

func (s *Store) persist(st *state) error {
	if !st.dirty {
		return nil
	}
	if err := syncFile(filepath.Join(st.path, "events.jsonl")); err != nil {
		return err
	}
	if err := syncFile(filepath.Join(st.path, "replay.jsonl")); err != nil {
		return err
	}
	meta := metaFile{SessionInfo: *st.info, checkpoint: st.checkpoint, ViewSeq: st.viewSeq}
	if err := writeJSON(filepath.Join(st.path, "meta.json"), &meta); err != nil {
		return err
	}
	if err := syncFile(filepath.Join(st.path, "meta.json")); err != nil {
		return err
	}
	st.dirty = false
	return nil
}

func (s *Store) flushLocked(id string) {
	st, ok := s.cache[id]
	if !ok {
		return
	}
	if st.flushTimer != nil {
		st.flushTimer.Stop()
		st.flushTimer = nil
	}
	if err := s.persist(st); err != nil {
		s.onError(id, err)
	}
}

// Flush 立即落盘。
func (s *Store) Flush(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.flushLocked(id)
}

// ReportingCursor 返回原始日志序号和偏移；成功返回前同步此前的事件。
// 该序号不等于客户端投影的 viewSeq。
func (s *Store) ReportingCursor(id string) (int64, int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.state(id)
	if err != nil {
		return 0, 0, err
	}
	if st == nil {
		return 0, 0, errors.New("Session not found")
	}
	if err := s.persist(st); err != nil {
		return 0, 0, err
	}
	if err := syncFile(filepath.Join(st.path, "events.jsonl")); err != nil {
		return 0, 0, err
	}
	return st.lastSeq, st.eventBytes, nil
}

// FlushAll 落盘全部已缓存的会话。
func (s *Store) FlushAll() {
	s.mu.Lock()
	defer s.mu.Unlock()
	for id := range s.cache {
		s.flushLocked(id)
	}
}

// Release 落盘并从缓存里去掉。
func (s *Store) Release(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.flushLocked(id)
	delete(s.cache, id)
}

// Delete 删除会话目录。
func (s *Store) Delete(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.flushLocked(id)
	delete(s.cache, id)
	path, err := s.path(id)
	if err != nil {
		return err
	}
	return os.RemoveAll(path)
}

// ToolCall 按需读取某次工具调用的完整记录：先看当前轮次，再倒读 replay。
func (s *Store) ToolCall(id, toolCallID string) (*ToolCall, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.state(id)
	if err != nil || st == nil {
		return nil, err
	}
	if st.pending != nil {
		if tool, ok := st.pending.toolCalls[toolCallID]; ok {
			return tool, nil
		}
	}
	var found *ToolCall
	err = readLinesReverse(filepath.Join(st.path, "replay.jsonl"), st.replayBytes, reverseOptions{}, func(line Line) error {
		var rec ReplayRecord
		if err := json.Unmarshal(line.Raw, &rec); err != nil {
			return err
		}
		if tool, ok := rec.ToolCalls[toolCallID]; ok {
			found = tool
			return errStop
		}
		return nil
	})
	return found, err
}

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
	Limit     *float64
	Cursor    string
	Direction string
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
		return &HistoryPage{Session: st.info.Clone(), EventSeq: st.viewSeq, Messages: messages, ToolCalls: tools, OlderCursor: older, NewerCursor: newer}
	}
	if direction == "older" {
		latest := options.Cursor == ""
		if latest {
			includePending()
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

// summary 读一个会话的列表摘要；meta 损坏时尝试从事件日志重建，否则跳过并上报。
func (s *Store) summary(id string) *Summary {
	cached, isCached := s.cache[id]
	var info *SessionInfo
	if isCached {
		info = cached.info
	} else {
		var saved SessionInfo
		if data, err := os.ReadFile(filepath.Join(s.dir, id, "meta.json")); err == nil && json.Unmarshal(data, &saved) == nil && saved.ID == id && saved.Cwd != "" && saved.Status != "" && saved.UpdatedAt != "" {
			saved.normalize()
			// 列表只换内存里的路径；写回 meta 与重建投影等会话真正被打开时再做
			relocateDefaultWorkspace(&saved, s.profileDir)
			info = &saved
		} else {
			st, err := s.state(id)
			if err != nil {
				s.onError(id, err)
				return nil
			}
			if st != nil {
				info = st.info
				isCached = true
			}
		}
	}
	if info == nil {
		s.onError(id, errors.New("Session metadata is missing"))
		return nil
	}
	status := info.Status
	if !isCached && status == "running" {
		status = "interrupted"
	}
	return &Summary{ID: id, Cwd: info.Cwd, IsDefaultWorkspace: info.IsDefaultWorkspace, ProjectID: info.ProjectID, Title: info.Title, TitleSource: info.TitleSource, Status: status, CreatedAt: info.CreatedAt, UpdatedAt: info.UpdatedAt, Pinned: info.Pinned, ArchivedAt: info.ArchivedAt, Parent: info.Parent, Agent: info.Agent, Capabilities: info.Capabilities}
}

// List 列出全部会话：置顶的在前，其余按最近活动；归档的不过滤，客户端自己分区。
func (s *Store) List() []*Summary {
	s.mu.Lock()
	defer s.mu.Unlock()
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

// FileTool 找出改过这个文件的那次工具调用：先看进行中的一轮，再倒着翻回放缓存。
func (s *Store) FileTool(id, path, toolCallID, messageID string) (*ToolCall, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.state(id)
	if err != nil {
		return nil, err
	}
	var file *FileChange
	if st != nil {
		for i := range st.info.Files {
			if st.info.Files[i].Path == path {
				file = &st.info.Files[i]
			}
		}
	}
	if st == nil || file == nil {
		return nil, errors.New("File is not part of this session")
	}
	wanted := toolCallID
	if wanted == "" {
		wanted = file.ToolCallID
	}
	// 搬家前的调用按旧目录换算过，搬家后写到旧位置的没有换算：两种写法都认
	matches := func(tool *ToolCall) bool {
		for _, previous := range [][]string{relocatedFrom(st.info), nil} {
			for _, change := range successfulFileChanges(tool, st.info.Cwd, previous, "") {
				if change.Path == path {
					return true
				}
			}
		}
		return false
	}
	if st.pending != nil {
		if pending, ok := st.pending.toolCalls[wanted]; ok && pending != nil {
			inMessage := messageID == ""
			for _, message := range st.pending.messages {
				if message.ID != messageID {
					continue
				}
				for _, change := range message.Files {
					if change.Path == path && change.ToolCallID == wanted {
						inMessage = true
					}
				}
			}
			if inMessage && matches(pending) {
				return pending, nil
			}
		}
	}
	var found *ToolCall
	err = readLinesReverse(filepath.Join(st.path, "replay.jsonl"), st.replayBytes, reverseOptions{}, func(line Line) error {
		var rec ReplayRecord
		if err := json.Unmarshal(line.Raw, &rec); err != nil {
			return err
		}
		if messageID != "" && (rec.Message == nil || rec.Message.ID != messageID) {
			return nil
		}
		if tool, ok := rec.ToolCalls[wanted]; ok && tool != nil && matches(tool) {
			found = tool
			return errStop
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	if found == nil {
		return nil, errors.New("File change not found")
	}
	return found, nil
}
