/**
 * [INPUT]: 依赖兼容旧原生事件的日志解码、投影、活动时间恢复与原子文件写入。
 * [OUTPUT]: 交付回执作为真实协议记录且不生成正文或成果；恢复独立交付账本的最大修订；提供会话存取、历史投影及持久化游标；读取时恢复活动时间并修正随数据目录搬家的普通对话工作目录；检查点保留已投影的 Goal 标识，恢复不重复目标输入。
 * [POS]: 优先从原始事件重建旧检查点。重建确认日志到达已提交位置后才可截去未提交尾行或替换回放。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package store

import (
	"encoding/json"
	"errors"
	"fmt"
	"github.com/google/uuid"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

// 会话目录：meta.json（会话摘要、资源选择与投影检查点）、events.jsonl（原始引擎消息）、replay.jsonl（可重建的 UI 历史）。
// 写入顺序为先追加原始消息、再更新投影、最后原子替换 meta；检查点无效时从原始消息顺序重建投影。

var sessionID = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$`)

// OutlineTextChars 是大纲条目保留的正文开头长度。
const OutlineTextChars = 200

const maxPageBytes = 8 * 1024 * 1024

var conversationRequests = map[string]bool{"session/sendMessage": true, "session/steer": true, "session/switchMode": true, "session/setThinking": true, "session/compact": true, "session/destroy": true, "cancel": true, "permission/respond": true, "question/respond": true, "delivery/respond": true}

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
	ProjectedGoalID  string `json:"projected_goal_id,omitempty"`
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
	ProjectedGoalID  string  `json:"projected_goal_id,omitempty"`
	ViewSeq          *int64  `json:"view_seq"`
}

type outlineIndex struct {
	mu         sync.Mutex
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
	forkStops     *forkStopIndex
	flushTimer    *time.Timer
	queue         *SessionQueue
	deliveries    []deliveryRecord
}

// EventInput 是要记录的一条引擎消息。
type EventInput struct {
	HandoffInput   *HandoffInput
	InputSnapshot  *InputSnapshot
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
	// MessageTimings 是这条事件收尾的助手消息的起止时间；正文早已实时送达，客户端只补用时
	MessageTimings []MessageTiming
}

type MessageOrigin struct {
	ID     string  `json:"id"`
	Origin *Origin `json:"origin"`
}

// MessageTiming 随消息结束时间一并下发已定稿的来源，不重发正文或工具输出。
type MessageTiming struct {
	ForkBlocked   bool           `json:"forkBlocked,omitempty"`
	Forkable      bool           `json:"forkable,omitempty"`
	SearchSources []SearchSource `json:"searchSources,omitempty"`
	ID            string         `json:"id"`
	StartedAt     int64          `json:"startedAt"`
	EndedAt       int64          `json:"endedAt"`
}

// Store 是一个 profile 下的全部会话记录。
type Store struct {
	dir string
	// profileDir 是当前 profile 目录；普通对话的工作目录在它下面，数据目录搬家后据此修正
	profileDir string
	mu         sync.Mutex
	cache      map[string]*state
	loading    map[string]*sessionLoad
	readers    map[string]*historyReaders
	failures   map[string]loadFailure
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
	return &Store{dir: dir, profileDir: profileDir, cache: map[string]*state{}, loading: map[string]*sessionLoad{}, readers: map[string]*historyReaders{}, failures: map[string]loadFailure{}, onError: onError}, nil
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
	s.waitForLoad(info.ID)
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

// CachedSnapshot 只复制已发布会话的元信息和同一修订号。
func (s *Store) CachedSnapshot(id string) (*SessionInfo, int64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if st := s.cache[id]; st != nil {
		return st.info.Clone(), st.viewSeq
	}
	return nil, 0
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

// fromCheckpoint 按 meta 里的检查点恢复状态：会话信息取 meta，事件从检查点之后接着投影。
func (s *Store) fromCheckpoint(plan *loadPlan) *state {
	saved := plan.saved
	restored := s.restoreActivityAt(plan.path, saved, 0)
	st := s.newState(plan.path, &saved.SessionInfo)
	st.dirty = restored
	st.checkpoint = checkpoint{SchemaVersion: SchemaVersion, ReplayVersion: ReplayVersion, Engine: "ohmyagent", EngineSessionID: plan.id, ReplayGeneration: *saved.ReplayGeneration, LastEventSeq: deref(saved.LastEventSeq), ReplayAppliedSeq: *saved.ReplayAppliedSeq, EventsOffset: *saved.EventsOffset, ReplayBytes: *saved.ReplayBytes, MessageCount: *saved.MessageCount, ProjectedGoalID: saved.ProjectedGoalID}
	st.goalID = saved.ProjectedGoalID
	st.lastSeq = *saved.ReplayAppliedSeq
	st.eventBytes = *saved.EventsOffset
	st.replayBytes = *saved.ReplayBytes
	st.messages = *saved.MessageCount
	if st.messages > 0 && st.info.Parent == nil && st.info.Card == nil {
		st.info.Card = legacyCard(plan.replay)
		st.dirty = st.dirty || st.info.Card != nil
	}
	return st
}

// replayEvents 从 st.eventBytes 处起逐条投影事件日志，回放记录写进 replayPath（为空时不写）；返回最后一条完整事件的结束位置。
func (s *Store) replayEvents(st *state, eventPath, replayPath string) (int64, error) {
	return readEvents(eventPath, st.eventBytes, st.lastSeq, func(line Line, event *Event) error {
		st.lastSeq = event.Seq
		st.eventBytes = line.End
		_, err := s.project(st, event, replayPath)
		return err
	})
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
func (s *Store) load(plan *loadPlan, files loadFiles) (*state, error) {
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
		st = s.rebuildState(plan)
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
		var bad invalidRecord
		if rebuild && errors.As(err, &bad) && plan.canRecoverCheckpoint(files) && bad.offset < *saved.EventsOffset {
			if err := plan.recoverCheckpoint(files, rebuiltPath, bad); err != nil {
				return nil, err
			}
			// 已持久发布有效检查点。增量重放即使中断，下次打开也从该点继续。
			return s.load(plan, files)
		}
		return nil, err
	}
	if err := plan.checkEventEnd(completeBytes, st.lastSeq); err != nil {
		return nil, err
	}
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
	if err := loadDeliveries(st); err != nil {
		return nil, err
	}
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
			return nil, err
		}
		s.checkpoint(st)
		st.viewSeq++
		st.dirty = true
	}
	if err := s.persist(st); err != nil {
		return nil, err
	}
	return st, nil
}

// 子会话在父会话收尾前都属于同一轮。磁盘重建和离线核对必须从相同的初态投影。
func (s *Store) rebuildState(plan *loadPlan) *state {
	initial := plan.saved.SessionInfo.Clone()
	initial.Files = []FileChange{}
	initial.TaskSubjects = nil
	initial.Status = "created"
	if initial.Parent != nil {
		initial.Status = "running"
	}
	initial.UpdatedAt = initial.CreatedAt
	return s.newState(plan.path, initial)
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
	if st.messages == 0 && st.info.Card == nil && st.info.Parent == nil && st.pending != nil && len(st.pending.messages) > 0 {
		if first := st.pending.messages[0]; first.Role == "user" && first.Origin == nil {
			st.info.Card = messageCard(first)
		}
	}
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
		st.checkpoint.ProjectedGoalID = st.goalID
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
	event := &Event{Version: 1, Seq: st.lastSeq + 1, At: at, Direction: input.Direction, Message: input.Message, RequestMethod: input.RequestMethod, QueueMessageID: input.QueueMessageID, InputSnapshot: input.InputSnapshot, HandoffInput: input.HandoffInput}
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
	var timings []MessageTiming
	for _, rec := range records {
		if m := rec.Message; m != nil && m.Role == "assistant" && m.EndedAt != nil {
			timings = append(timings, MessageTiming{ForkBlocked: m.ForkBlocked, Forkable: m.Forkable, ID: m.ID, StartedAt: m.StartedAt, EndedAt: *m.EndedAt, SearchSources: m.SearchSources})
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
	return &RecordedEvent{EventSeq: st.viewSeq, MessageID: st.lastMessageID, Finished: len(records) > 0 && st.pending == nil, MessageOrigins: origins, MessageTimings: timings}, nil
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

func (s *Store) flushLocked(id string) error {
	st, ok := s.cache[id]
	if !ok {
		return nil
	}
	if st.flushTimer != nil {
		st.flushTimer.Stop()
		st.flushTimer = nil
	}
	if err := s.persist(st); err != nil {
		s.onError(id, err)
		return err
	}
	return nil
}

// Flush 立即落盘。
func (s *Store) Flush(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.waitForLoad(id)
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
	for id := range s.loading {
		s.waitForLoad(id)
	}
	for id := range s.cache {
		s.flushLocked(id)
	}
}

// Release 落盘并从缓存里去掉。
func (s *Store) Release(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.waitForLoad(id)
	s.flushLocked(id)
	delete(s.cache, id)
	delete(s.failures, id)
}

// Delete 删除会话目录。
func (s *Store) Delete(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.waitForLoad(id)
	s.flushLocked(id)
	delete(s.cache, id)
	path, err := s.path(id)
	if err != nil {
		return err
	}
	delete(s.failures, id)
	finish := s.beginFileChange(id)
	defer finish(nil)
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
			copied := *tool
			return &copied, nil
		}
	}
	replay, end := filepath.Join(st.path, "replay.jsonl"), st.replayBytes
	finishRead := s.beginHistoryRead(id)
	defer finishRead()
	var found *ToolCall
	err = readLinesReverse(replay, end, reverseOptions{}, func(line Line) error {
		rec, err := decodeReplay(line)
		if err != nil {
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
	cwd, roots := st.info.Cwd, relocatedFrom(st.info)
	matches := func(tool *ToolCall) bool {
		for _, previous := range [][]string{roots, nil} {
			for _, change := range successfulFileChanges(tool, cwd, previous, "") {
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
				copied := *pending
				return &copied, nil
			}
		}
	}
	replay, end := filepath.Join(st.path, "replay.jsonl"), st.replayBytes
	finishRead := s.beginHistoryRead(id)
	defer finishRead()
	var found *ToolCall
	err = readLinesReverse(replay, end, reverseOptions{}, func(line Line) error {
		rec, err := decodeReplay(line)
		if err != nil {
			return err
		}
		if messageID != "" && rec.Message.ID != messageID {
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
