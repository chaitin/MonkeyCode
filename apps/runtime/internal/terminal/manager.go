// [INPUT]: 依赖会话查询、runtime 生命周期、PTY 后端与内存终端工厂。
// [OUTPUT]: 提供会话内独立槽位的查询、幂等创建和活动列表；只为已存在会话登记槽位。记录 PTY 与 VT 检查的进度、耗时以及后端不可用的原因。
// [POS]: 每个 profile 的终端所有者；磁盘查询不持全局锁，断线不结束进程。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package terminal

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"sort"
	"strconv"
	"sync"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/terminal/pty"
	"github.com/chaitin/MonkeyAI/runtime/internal/terminal/vt"
	"github.com/google/uuid"
)

type slot struct {
	revision uint64
	deleting bool
	current  *instance
	last     *retired
}

type retired struct {
	request OpenRequest
	state   State
}
type input struct {
	data       []byte
	source     string
	generation uint64
	allowed    func() bool
	complete   func(int, error)
	done       chan struct{}
}

type instance struct {
	resizeFlight                           *resizeFlight
	request                                OpenRequest
	session                                Session
	config                                 pty.Config
	state                                  string
	created, ended                         time.Time
	ctx                                    context.Context
	cancel                                 context.CancelFunc
	process                                pty.Process
	virtual                                emulator
	started, readDone, waitDone, writeDone chan struct{}
	changed                                chan struct{}
	wake                                   chan struct{}
	cleanupDone                            chan struct{}
	cleaning, released                     bool
	cleanupErr                             error
	reason, lastError                      string
	exitCode                               *int
	size                                   pty.Size
	truncated                              bool
	cache                                  []Event
	cacheBytes                             int
	sequence                               uint64
	controller                             *Controller
	generation                             uint64
	users, replies                         []*input
	userBytes, replyBytes                  int
	flight                                 *input
	replyTurn                              bool
	render                                 sync.Mutex
	nextOutput                             time.Time
}

type resizeFlight struct {
	source     string
	generation uint64
	done       chan struct{}
}

type Manager struct {
	connections                     map[string]*Connection
	views                           map[viewKey]*viewRecord
	regular                         int
	candidate                       *Connection
	mu                              sync.Mutex
	options                         Options
	ctx                             context.Context
	cancel                          context.CancelFunc
	id                              string
	slots                           map[string]*slot
	instances                       map[string]*instance
	active, cacheBytes, cacheEvents int
	closed                          bool
	backendErr                      error
	order                           uint64
	nextOutput                      time.Time
	nextDelivery                    time.Time
}

func New(options Options) (*Manager, error) {
	if options.Lookup == nil {
		return nil, errors.New("terminal session lookup is required")
	}
	if options.Context == nil {
		options.Context = context.Background()
	}
	if options.Backend == nil {
		if options.Log != nil {
			options.Log("startup: selecting terminal PTY backend")
		}
		options.Backend = pty.New(options.ResourceDirectory)
	}
	if options.Config == nil {
		options.Config = defaultConfig
	}
	if options.now == nil {
		options.now = time.Now
	}
	if options.virtual == nil {
		options.virtual = newEmulator
	}
	ctx, cancel := context.WithCancel(options.Context)
	m := &Manager{options: options, ctx: ctx, cancel: cancel, id: uuid.NewString(), slots: map[string]*slot{}, instances: map[string]*instance{}, connections: map[string]*Connection{}, views: map[viewKey]*viewRecord{}}
	if options.Log != nil {
		options.Log("startup: checking terminal PTY backend=" + options.Backend.Name())
	}
	ptyStart := time.Now()
	ptyErr := options.Backend.Available()
	ptyElapsed := time.Since(ptyStart)
	if options.Log != nil {
		options.Log(fmt.Sprintf("startup: checking terminal VT parser pty_ms=%d", ptyElapsed.Milliseconds()))
	}
	vtStart := time.Now()
	m.backendErr = errors.Join(ptyErr, vt.Available())
	if options.Log != nil {
		options.Log(fmt.Sprintf("startup: terminal checks completed vt_ms=%d", time.Since(vtStart).Milliseconds()))
	}
	if m.backendErr != nil && options.Log != nil {
		options.Log("terminal backend unavailable: " + m.backendErr.Error())
	}
	return m, nil
}

func newEmulator(ctx context.Context, size pty.Size) (emulator, error) {
	value, err := vt.NewContext(ctx, size)
	if err != nil {
		// 不能将 (*vt.Emulator)(nil) 转成非空接口，失败收尾会误调用 nil 接收者。
		return nil, err
	}
	return value, nil
}

func (m *Manager) InstanceID() string { return m.id }
func (m *Manager) Available() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return !m.closed && m.backendErr == nil
}

func validUUID(id string) bool {
	parsed, err := uuid.Parse(id)
	return err == nil && parsed.String() == id
}

func (m *Manager) state(t *instance) State {
	s := m.slots[slotKey(t.session.ID, t.request.Slot)]
	shell := ""
	if t.config.Shell != "" {
		shell = filepath.Base(t.config.Shell)
	}
	value := State{RuntimeInstanceID: m.id, SessionID: t.session.ID, TerminalID: t.request.TerminalID, Slot: t.request.Slot, SlotRevision: s.revision, Deleting: s.deleting, State: t.state,
		Title: t.session.Title, Cwd: t.session.Cwd, Shell: shell, Size: t.size, InitialSize: t.request.Size, CreatedAt: t.created.UTC().Format(time.RFC3339Nano), LastError: t.lastError,
		FirstSeq: t.sequence + 1, LastSeq: t.sequence, ControlGeneration: t.generation, OutputTruncated: t.truncated}
	if len(t.cache) > 0 {
		value.FirstSeq = t.cache[0].Seq
	}
	if t.exitCode != nil {
		code := *t.exitCode
		value.ExitCode = &code
	}
	if t.controller != nil {
		controller := *t.controller
		value.Controller = &controller
	}
	value.ControlPending = m.controlPending(t)
	return value
}

// 槽位零兼容旧客户端；固定八个槽位避免反复开关标签增长墓碑。
func slotKey(sessionID string, index uint32) string {
	if index == 0 {
		return sessionID
	}
	return sessionID + "\x00" + strconv.FormatUint(uint64(index), 10)
}

func (m *Manager) Get(sessionID string, indexes ...uint32) (State, error) {
	var index uint32
	if len(indexes) > 0 {
		index = indexes[0]
	}
	if index >= MaxTerminals {
		return State{}, failure("invalid_terminal_attachment")
	}
	key := slotKey(sessionID, index)
	m.mu.Lock()
	m.expire()
	if s := m.slots[key]; s != nil && s.current != nil {
		state := m.state(s.current)
		m.mu.Unlock()
		return state, nil
	}
	if s := m.slots[key]; s != nil && s.last != nil {
		state := s.retiredState()
		m.mu.Unlock()
		return state, nil
	}
	m.mu.Unlock()
	if _, err := m.options.Lookup(sessionID); err != nil {
		return State{}, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.slots[key]
	if s == nil {
		s = &slot{deleting: m.slots[sessionID] != nil && m.slots[sessionID].deleting}
		m.slots[key] = s
	}
	if s.current != nil {
		return m.state(s.current), nil
	}
	if s.last != nil {
		return s.retiredState(), nil
	}
	return State{RuntimeInstanceID: m.id, SessionID: sessionID, Slot: index, SlotRevision: s.revision, State: "empty", Deleting: s.deleting, FirstSeq: 1}, nil
}

func (m *Manager) List() List {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.expire()
	result := List{RuntimeInstanceID: m.id, ActiveCount: m.active, MaxTerminals: MaxTerminals, Items: []State{}}
	for _, t := range m.instances {
		if !t.released {
			result.Items = append(result.Items, m.state(t))
		}
	}
	sort.Slice(result.Items, func(i, j int) bool { return result.Items[i].CreatedAt < result.Items[j].CreatedAt })
	return result
}

func (m *Manager) Open(request OpenRequest) (State, error) {
	if request.RuntimeInstanceID != m.id {
		return State{}, failure("terminal_stale_instance")
	}
	if request.Slot >= MaxTerminals || !validUUID(request.TerminalID) || request.ExpectedRevision > MaxSafeInteger {
		return State{}, failure("invalid_terminal_attachment")
	}
	if !request.Size.Valid() {
		return State{}, failure("invalid_terminal_size")
	}
	session, err := m.options.Lookup(request.SessionID)
	if err != nil {
		return State{}, err
	}
	if session.ID != request.SessionID || session.Cwd == "" {
		return State{}, failure("terminal_not_found")
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.expire()
	if m.closed || m.backendErr != nil {
		return State{}, failure("terminal_unavailable")
	}
	if existing := m.instances[request.TerminalID]; existing != nil {
		if existing.request != request {
			return State{}, conflict("parameters_changed")
		}
		return m.state(existing), nil
	}
	s := m.slots[slotKey(request.SessionID, request.Slot)]
	if s == nil {
		s = &slot{}
	}
	if s.deleting || m.slots[request.SessionID] != nil && m.slots[request.SessionID].deleting {
		return State{}, conflict("session_deleting")
	}
	if s.last != nil && s.last.request.TerminalID == request.TerminalID {
		if s.last.request != request {
			return State{}, conflict("parameters_changed")
		}
		return s.retiredState(), nil
	}
	if s.revision != request.ExpectedRevision || s.current != nil && !s.current.released {
		return State{}, conflict("slot_changed")
	}
	if m.active >= MaxTerminals {
		return State{}, limit("active_terminals")
	}
	ctx, cancel := context.WithCancel(m.ctx)
	t := &instance{request: request, session: session, size: request.Size, state: "starting", created: m.options.now(), ctx: ctx, cancel: cancel,
		started: make(chan struct{}), readDone: make(chan struct{}), waitDone: make(chan struct{}), writeDone: make(chan struct{}), changed: make(chan struct{}), wake: make(chan struct{}, 1)}
	s.revision++
	s.last = nil
	s.current = t
	m.slots[slotKey(request.SessionID, request.Slot)] = s
	m.active++
	m.instances[request.TerminalID] = t
	go m.start(t)
	return m.state(t), nil
}

func (s *slot) retiredState() State {
	state := s.last.state
	state.SlotRevision, state.Deleting = s.revision, s.deleting
	return state
}

func (m *Manager) find(identity Identity) (*instance, error) {
	if identity.RuntimeInstanceID != m.id {
		return nil, failure("terminal_stale_instance")
	}
	t := m.instances[identity.TerminalID]
	if t == nil || t.session.ID != identity.SessionID {
		return nil, failure("terminal_not_found")
	}
	return t, nil
}

func (m *Manager) notify(t *instance) { close(t.changed); t.changed = make(chan struct{}) }
func (m *Manager) wakeWriter(t *instance) {
	select {
	case t.wake <- struct{}{}:
	default:
	}
}
