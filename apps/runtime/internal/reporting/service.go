/**
 * [INPUT]: 依赖上报存储、引擎类型与账号 API。设备服务在授权与设备绑定成功后通知上传线程。
 * [OUTPUT]: 提供登记、开启、轮次封存、删除与同步状态接口；开轮兜底登记，不覆盖旧文件，未知策略下保存新轮次边界，原始日志删除等待策略确认及报告生成。
 * 开轮固定执行专家；借用父快照只影响专家技能的资源命名空间。
 * [POS]: 会话生命周期与后台上传之间的协调层；分别保留元数据与轮次的退避。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package reporting

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

type Options struct {
	ProfileDir    string
	API           *controlplane.API
	Device        Device
	DeviceReady   <-chan struct{}
	EngineVersion func() string
	Log           func(string)
}

// ErrParentNotRegistered 允许会话层先补父元数据，再重试子会话登记。
var ErrParentNotRegistered = errors.New("reporting_parent_not_registered")

type Service struct {
	opts             Options
	root             string
	mu               sync.Mutex
	states           map[string]*diskState
	discoveries      map[string]*toolDiscovery
	enabled          bool
	known            bool
	paused           bool
	corrupt          int
	etag             string
	nextPolicy       time.Time
	nextDevice       time.Time
	lastDeviceEngine string
	retry            map[uploadKey]time.Time
	attempts         map[uploadKey]uploadAttempt
	globalRetry      time.Time
	errorCode        string
	ctx              context.Context
	transport        context.Context
	cancelTransport  context.CancelFunc
	cancel           context.CancelFunc
	done             chan struct{}
	wake             chan struct{}
	deviceBound      chan struct{}
	start            sync.Once
	buildWake        chan struct{}
	buildGate        chan struct{}
	buildRetry       map[string]time.Time
}
type Status struct {
	Enabled         bool   `json:"enabled"`
	PolicyKnown     bool   `json:"policyKnown"`
	PendingTurns    int64  `json:"pendingTurns"`
	PendingSessions int    `json:"pendingSessions"`
	PendingBytes    int64  `json:"pendingBytes"`
	HeldSessions    int    `json:"heldSessions"`
	LastSuccess     string `json:"lastSuccess,omitempty"`
	Error           string `json:"error,omitempty"`
	Warning         bool   `json:"warning"`
}

func New(opts Options) (*Service, error) {
	ctx, cancel := context.WithCancel(context.Background())
	transport, cancelTransport := context.WithCancel(ctx)
	s := &Service{
		opts: opts, root: filepath.Join(opts.ProfileDir, "runtime", "reporting"),
		ctx: ctx, cancel: cancel, transport: transport, cancelTransport: cancelTransport,
		states: map[string]*diskState{}, discoveries: map[string]*toolDiscovery{},
		retry: map[uploadKey]time.Time{}, attempts: map[uploadKey]uploadAttempt{},
		done: make(chan struct{}), wake: make(chan struct{}, 1), deviceBound: make(chan struct{}, 1),
		buildWake: make(chan struct{}, 1), buildGate: make(chan struct{}, 1), buildRetry: map[string]time.Time{},
	}
	s.buildGate <- struct{}{}
	if !validID(opts.Device.MachineID) {
		cancel()
		return nil, errors.New("reporting_invalid_machine_id")
	}
	if err := s.load(); err != nil {
		cancel()
		return nil, err
	}
	return s, nil
}
func (s *Service) log(line string) {
	if s.opts.Log != nil {
		s.opts.Log(line)
	}
}
func (s *Service) client() Client {
	version := ""
	if s.opts.EngineVersion != nil {
		version = s.opts.EngineVersion()
	}
	return Client{Type: s.opts.Device.ClientType, MachineID: s.opts.Device.MachineID, Version: s.opts.Device.ClientVersion, EngineVersion: version, RuntimeVersion: s.opts.Device.RuntimeVersion}
}
func (s *Service) Enabled() bool {
	if s == nil {
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.enabled && !s.paused
}
func (s *Service) notify() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

// DeviceBound 允许上次因设备证明被拒的请求提前重试。上传线程会先收完在途响应。
func (s *Service) DeviceBound() {
	if s == nil {
		return
	}
	select {
	case s.deviceBound <- struct{}{}:
	default:
	}
}

func (s *Service) Start() {
	if s != nil {
		s.start.Do(func() {
			var workers sync.WaitGroup
			workers.Add(2)
			go func() { defer workers.Done(); s.run() }()
			go func() { defer workers.Done(); s.buildLoop() }()
			go func() { workers.Wait(); close(s.done) }()
			s.notify()
			s.notifyBuild()
		})
	}
}
func (s *Service) Stop() {
	if s == nil {
		return
	}
	s.cancel()
	s.start.Do(func() { close(s.done) })
	<-s.done
}
func (s *Service) Pause() {
	if s == nil {
		return
	}
	s.mu.Lock()
	s.paused = true
	s.cancelTransport()
	s.mu.Unlock()
}
func (s *Service) Resume() {
	if s == nil {
		return
	}
	s.mu.Lock()
	if s.paused {
		s.transport, s.cancelTransport = context.WithCancel(s.ctx)
	}
	s.paused = false
	s.nextPolicy = time.Time{}
	s.globalRetry = time.Time{}
	s.mu.Unlock()
	s.notify()
}

// Register 在会话创建或新轮次开始时登记；未知策略暂存候选，已关闭时跳过，不回填历史轮次。
func (s *Service) Register(info *store.SessionInfo, transient bool) error {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.registerLocked(info, transient)
}

func (s *Service) registerLocked(info *store.SessionInfo, transient bool) error {
	if (s.known && !s.enabled) || s.paused {
		return nil
	}
	if !validID(info.ID) {
		return errors.New("reporting_invalid_session_id")
	}
	if s.states[info.ID] != nil {
		return nil
	}
	// load 会跳过损坏或丢失的状态；目录仍有报告时不能从轮次 1 重新登记。
	if entries, err := os.ReadDir(s.folder(info.ID)); err == nil && len(entries) > 0 {
		return errors.New("reporting_state_unreadable")
	} else if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if info.Parent != nil {
		parent := s.states[info.Parent.SessionID]
		if parent == nil {
			return ErrParentNotRegistered
		}
		if parent.Purged || parent.Excluded || parent.Session.Client.MachineID != s.opts.Device.MachineID {
			return nil
		}
	}
	metadata := sessionMetadata(info, s.client())
	metadata.StateSeq = 1
	if transient {
		metadata.SessionType = "tool"
	}
	st := &diskState{Candidate: !s.known, Version: 2, Session: metadata, NextTurn: 1, Cwd: info.Cwd, Transient: transient}
	if err := s.save(info.ID, st); err != nil {
		return err
	}
	s.notify()
	return nil
}
func (s *Service) Update(info *store.SessionInfo) error {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	prev := s.states[info.ID]
	if prev == nil || prev.Purged {
		return nil
	}
	// 重试保留登记时的客户端身份；重启不能改变同一 state_seq 的内容。
	metadata := sessionMetadata(info, prev.Session.Client)
	metadata.SessionType = prev.Session.SessionType
	metadata.StateSeq = prev.Session.StateSeq
	metadata.DeletedAt = prev.Session.DeletedAt
	old, _ := json.Marshal(prev.Session)
	next, _ := json.Marshal(metadata)
	if string(old) == string(next) {
		return nil
	}
	st := cloneState(prev)
	metadata.StateSeq++
	st.Session = metadata
	if err := s.save(info.ID, st); err != nil {
		return err
	}
	s.notify()
	return nil
}

type Begin struct {
	Info      *store.SessionInfo
	Resources *engine.ResourceSnapshot
	// 借用父会话资源时只覆盖技能命名空间；执行专家始终取 Info.ExpertID。
	ResourceExpertID *string
	// Servers 是引擎服务名 → 资源选择里的服务键（服务端连接器是 server/<id>，本机与宿主能力是名字）
	Servers     map[string]string
	Input       Input
	CommandName string
	Seq         int64
	Offset      int64
	Transient   bool
}

func (s *Service) Begin(in Begin) error {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	// 每个开轮入口都兜底登记，普通输入、单轮会话及未来调用方不会因漏调 Register 静默丢失。
	if err := s.registerLocked(in.Info, in.Transient); err != nil {
		return err
	}
	prev := s.states[in.Info.ID]
	if !s.capturingLocked(prev) {
		return nil
	}
	if prev.PolicyPending != nil && (s.known || prev.PolicyPending.Discard) {
		if err := s.resolvePendingPolicyLocked(in.Info.ID, s.enabled); err != nil {
			return err
		}
		prev = s.states[in.Info.ID]
	}
	if prev.Pending != nil {
		return errors.New("reporting_turn_pending")
	}
	resourceExpertID := in.Info.ExpertID
	if in.ResourceExpertID != nil {
		resourceExpertID = *in.ResourceExpertID
	}
	snapshot, resources, err := NormalizeSnapshot(in.Resources, in.Servers, resourceExpertID)
	if err != nil {
		return err
	}
	if err = durableJSON(s.snapshotPath(in.Info.ID, snapshot.ID), snapshot); err != nil {
		return err
	}
	st := cloneState(prev)
	if !s.known && !st.Candidate && st.PolicyPending == nil {
		st.PolicyPending = &policyPending{From: st.NextTurn}
	}
	c := s.client()
	if in.Input.Kind == "" {
		in.Input.Kind = "prompt"
	}
	if in.Input.Origin.ClientType == "" {
		in.Input.Origin = Origin{ClientType: c.Type, MachineID: c.MachineID}
	}
	st.Cwd = in.Info.Cwd
	p := &pending{Turn: Turn{Index: st.NextTurn, InputSeq: in.Seq + 1, StartedAt: stamp(), ModelID: serverID(in.Info.Model), Thinking: in.Info.Thinking, SnapshotID: snapshot.ID, ClientVersion: c.Version, EngineVersion: c.EngineVersion, Input: in.Input}, Offset: in.Offset, Resources: resources}
	// 字符串指针只能编码为字符串或 null；新轮次明确身份，旧轮次不回填。
	p.Turn.ExpertID, _ = json.Marshal(ptr(normalizedResourceID(in.Info.ExpertID)))
	p.ResourceRevision = snapshot.Revision
	if in.CommandName != "" {
		skill := skillFor(resources, in.CommandName, "user", true)
		p.Command = &skill
		p.Turn.Input.CommandSkillID = skill.ID
	}
	if p.Turn.Thinking != nil {
		copied := *p.Turn.Thinking
		p.Turn.Thinking = &copied
	}
	st.NextTurn++
	st.Pending = p
	if err := s.save(in.Info.ID, st); err != nil {
		return err
	}
	s.clearDiscoveryLocked(in.Info.ID)
	return nil
}
func (s *Service) HasPending(id string) bool {
	if s == nil {
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	st := s.states[id]
	return st != nil && st.Pending != nil
}
func (s *Service) Enrolled(id string) bool {
	if s == nil {
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	st := s.states[id]
	return st != nil && !st.Purged && !st.Excluded
}

// Rejected 只回滚引擎明确的 busy 拒绝。传输失败无法证明未执行，必须收尾。
func (s *Service) Rejected(id string) error {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	prev := s.states[id]
	if prev == nil || prev.Pending == nil {
		return nil
	}
	st := cloneState(prev)
	st.NextTurn = st.Pending.Turn.Index
	st.Pending = nil
	st.Terminal = nil
	if err := s.save(id, st); err != nil {
		return err
	}
	s.clearDiscoveryLocked(id)
	return nil
}
func (s *Service) Finish(id string, info *engine.TurnStopped) error {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.sealLocked(id, termination(info, stamp()), false); err != nil {
		return err
	}
	s.notifyBuild()
	s.notify()
	return nil
}

// Deleted 只标记本机删除；统计目录继续保留在当前账号下。
func (s *Service) Deleted(id string) error {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	st := s.states[id]
	if st == nil {
		s.mu.Unlock()
		return nil
	}
	// 收尾提交失败后仍可重试删除；使用已冻结终态，不重算后续事件。
	if st.Pending != nil && st.Terminal != nil {
		if err := s.sealLocked(id, st.Terminal, false); err != nil {
			s.mu.Unlock()
			return err
		}
		st = s.states[id]
	}
	if st.Pending != nil {
		s.mu.Unlock()
		return errors.New("reporting_turn_pending")
	}
	if !st.Transient && st.PolicyPending != nil {
		s.mu.Unlock()
		return errors.New("reporting_policy_pending")
	}
	transient := st.Transient
	s.mu.Unlock()
	// 普通会话的原始日志即将删除；临时日志归统计目录所有，可由后台生成后再回收。
	if !transient {
		if err := s.buildThrough(context.Background(), id); err != nil {
			return err
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	prev := s.states[id]
	if prev == nil || prev.Session.DeletedAt != "" {
		return nil
	}
	next := cloneState(prev)
	next.Session.DeletedAt = stamp()
	if before(next.Session.DeletedAt, next.Session.StartedAt) {
		next.Session.DeletedAt = next.Session.StartedAt
	}
	next.Session.StateSeq++
	if err := s.save(id, next); err != nil {
		return err
	}
	s.notify()
	return nil
}

// RecordTransient 为临时会话保存恢复日志，不写入普通会话列表。
func (s *Service) RecordTransient(id string, exchange engine.Exchange) error {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	st := s.states[id]
	if st == nil || !st.Transient || st.Pending == nil {
		return nil
	}
	event := store.Event{Version: 1, At: stamp(), Direction: exchange.Direction, Message: exchange.Message, RequestMethod: exchange.RequestMethod}
	data, err := json.Marshal(event)
	if err != nil {
		return err
	}
	f, err := os.OpenFile(s.eventPath(id, st), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	defer f.Close()
	_, err = f.Write(append(data, '\n'))
	return err
}
func (s *Service) Status() Status {
	if s == nil {
		return Status{}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	status := Status{Enabled: s.enabled, PolicyKnown: s.known, HeldSessions: s.corrupt, Error: s.errorCode}
	for _, st := range s.states {
		if st.Purged || st.Excluded {
			continue
		}
		if reason := st.holdReason(); reason != "" {
			status.HeldSessions++
			if status.Error == "" {
				status.Error = reason
			}
		}
		count := st.NextTurn - 1 - st.AckedTurn
		if st.Pending != nil {
			count--
		}
		status.PendingTurns += count
		status.PendingBytes += st.Bytes
		if count > 0 || st.AckedState < st.Session.StateSeq {
			status.PendingSessions++
		}
		if st.LastSuccess > status.LastSuccess {
			status.LastSuccess = st.LastSuccess
		}
		if count > 0 && st.OldestPending != "" && time.Since(time.UnixMilli(millis(st.OldestPending))) > backlogWarningAge {
			status.Warning = true
		}
	}
	status.Warning = status.Warning || status.PendingBytes > backlogWarningBytes || status.HeldSessions > 0
	return status
}

// Drain 等待后台同步，不撤销凭据，也不启动第二个上传者。
func (s *Service) Drain(ctx context.Context) {
	if s == nil {
		return
	}
	s.notify()
	ticker := time.NewTicker(100 * time.Millisecond)
	defer ticker.Stop()
	for {
		status := s.Status()
		if !status.Enabled || status.PendingSessions == 0 {
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
func (s *Service) sessionIDs() []string {
	ids := make([]string, 0, len(s.states))
	for id := range s.states {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	return ids
}

// DeviceChanged 在引擎版本就绪后补登记；相同版本的重启不会重复登记。
func (s *Service) DeviceChanged() {
	if s == nil {
		return
	}
	version := s.client().EngineVersion
	s.mu.Lock()
	if version != s.lastDeviceEngine {
		s.nextDevice = time.Time{}
	}
	s.mu.Unlock()
	s.notify()
}
