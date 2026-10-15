/**
 * [INPUT]: 依赖身份、存储、引擎、配置同步与上报模块。
 * [OUTPUT]: 提供App 组合根和进程生命周期。
 * [POS]: 组装运行时子系统；按账号隔离数据与凭据。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// Package app 是 runtime 的组合根：对客户端讲 ACP（JSON-RPC 方法路由），对内驱动引擎、存储与同步。
// 方法表以 packages/protocol/src/methods.ts 为准，契约套件（packages/contract）按金样核对每个方法的应答。
package app

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/billing"
	"github.com/chaitin/MonkeyAI/runtime/internal/capability"
	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/models"
	"github.com/chaitin/MonkeyAI/runtime/internal/reporting"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	configsync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
)

// Version 由构建注入；契约金样里它被归一化成 <version>。
var Version = "0.1.0"

// ProtocolVersion 是 ACP 协议版本。
const ProtocolVersion = 1

// 关停时给会话收尾的总预算；加上引擎 stop 的 6s 必须小于宿主的 10s 强杀
const closeSessionsTimeout = 2500 * time.Millisecond

// Options 是组合根的依赖。
type Options struct {
	MachineID      string
	Device         reporting.Device
	ProfileDir     string
	EngineBin      string
	PermissionMode string
	ServerURL      string
	UserID         string
	DeviceName     string
	ClientVersion  string
	Platform       string
	DataKey        []byte
	// Credentials 是宿主在 init 里交来的凭据（刚登录的 token）
	Credentials json.RawMessage
	Log         func(line string)
}

// App 持有所有连接与子系统。
type App struct {
	reporting *reporting.Service
	opts      Options
	router    *jsonrpc.Router
	store     *store.Store
	local     *store.LocalConfig
	identity  *identity.Identity
	// handoff 是 init 交来的凭据有没有落盘：saved / unsaved；没交就是空。随 ready 报给宿主
	handoff    string
	api        *controlplane.API
	configSync *configsync.ConfigSync
	models     *models.Registry
	library    *session.Library
	engine     *engine.OhMyAgent
	clients    *session.Registry
	sessions   *session.Manager
	files      *attachedFiles
	// capabilityRegistry 登记在线能力；capabilities 把它们装进会话
	capabilityRegistry *capability.Registry
	capabilities       *session.Capabilities
	// resources 是账号资源目录，resourceClient 读写服务端资源；billing / feedback 是控制面的记账与反馈。没登录时都为 nil
	resources      *configsync.ResourceSync
	resourceClient *controlplane.ResourceClient
	billing        *billing.Client
	feedback       *billing.Feedback
	// defaultSkillPreparations 是设置页刚勾上的默认技能在后台准备的任务
	defaultSkillPreparations map[string]*skillPreparation
	mu                       sync.Mutex
	closing                  bool
	engineOnce               *engineStart
	viewRev                  int64
}

type engineStart struct {
	done chan struct{}
	err  error
}

// New 建组合根并登记全部方法。
func New(opts Options) (*App, error) {
	a := &App{opts: opts, router: jsonrpc.NewRouter()}
	log := a.log
	a.local = store.NewLocalConfig(opts.ProfileDir, opts.DataKey, false)
	sessions, err := store.NewStore(opts.ProfileDir, func(id string, err error) { log("session " + id + " is unreadable and was skipped: " + err.Error()) })
	if err != nil {
		return nil, err
	}
	a.store = sessions
	if len(opts.Credentials) > 0 && string(opts.Credentials) != "null" {
		a.handoff = "unsaved"
	}
	if opts.ServerURL != "" && opts.UserID != "" {
		a.identity = identity.New(identity.Options{ProfileDir: opts.ProfileDir, DataKey: opts.DataKey, ServerURL: opts.ServerURL, UserID: opts.UserID, Log: log})
		if handoff := identity.ParseHandoff(opts.Credentials); handoff != nil {
			if err := a.identity.Adopt(handoff); err == nil {
				a.handoff = "saved"
			}
		}
		a.api = controlplane.New(opts.ServerURL, func(ctx context.Context) (string, error) { return a.identity.AccessToken(ctx) })
		a.api.Rejected = a.identity.Rejected
		a.billing = billing.NewClient(a.api, opts.UserID, log)
		a.feedback = billing.NewFeedback(a.api, opts.ClientVersion, opts.Platform, log)
		a.resources = configsync.NewResourceSync(configsync.ResourceOptions{ProfileDir: opts.ProfileDir, UserID: opts.UserID, API: a.api, Log: log})
		a.resourceClient = controlplane.NewResourceClient(a.api, opts.UserID)
		a.configSync = configsync.New(configsync.Options{API: a.api, UserID: opts.UserID, DeviceName: opts.DeviceName, Keys: a.identity, Resources: a.resources, Log: log})
		a.models = models.NewRegistry(a.local, a.configSync)
	} else {
		a.models = models.NewRegistry(a.local, nil)
	}
	a.defaultSkillPreparations = map[string]*skillPreparation{}
	var source session.ResourceSource
	if a.resources != nil {
		source = a.resources
	}
	a.library = session.NewLibrary(opts.ProfileDir, a.local, source, log)
	// 新会话默认选择里旧版按服务名记的连接器选择，和会话一样按资源库认得的连接器 ID 迁到服务键
	a.local.SetConnectorIDs(a.library.ConnectorIDs)
	mode := opts.PermissionMode
	if mode == "" {
		mode = "auto"
	}
	eng, err := engine.NewOhMyAgent(engine.Options{Bin: opts.EngineBin, ProfileDir: opts.ProfileDir, PermissionMode: mode, AdditionalDirectories: a.local.AdditionalDirectories})
	if err != nil {
		return nil, err
	}
	a.engine = eng
	if a.api != nil && opts.MachineID != "" {
		device := opts.Device
		device.MachineID, device.DeviceName = opts.MachineID, opts.DeviceName
		device.ClientType, device.ClientVersion, device.RuntimeVersion = "desktop", opts.ClientVersion, Version
		a.reporting, err = reporting.New(reporting.Options{ProfileDir: opts.ProfileDir, API: a.api, Device: device, Log: log, EngineVersion: func() string {
			if info := eng.Info(); info != nil {
				return info.Version
			}
			return ""
		}})
		if err != nil {
			return nil, err
		}
	}
	handlers := eng.Handlers()
	handlers.Dropped = append(handlers.Dropped, func(count int) { log("engine dropped " + itoa(count) + " delta events") })
	handlers.Log = append(handlers.Log, func(line string) { log("[engine] " + line) })
	handlers.Exit = append(handlers.Exit, func(code int) {
		log("engine exited (" + itoa(code) + ")")
		a.mu.Lock()
		a.engineOnce = nil
		a.mu.Unlock()
	})
	a.capabilityRegistry = capability.NewRegistry()
	a.clients = session.NewRegistry(func(client session.Client) {
		a.capabilityRegistry.DropOwner(client)
		if a.sessions != nil {
			a.sessions.OnClientClosed()
		}
	})
	a.capabilities = session.NewCapabilities(session.CapabilityDeps{Registry: a.capabilityRegistry, Engine: eng, Alive: func(client session.Client) bool { return a.clients.Alive(client) }, Log: log})
	a.library.SetCapabilityExperts(a.capabilities.Experts)
	// 能力上下线：告诉所有客户端，已激活的会话经热更新拿到新的服务列表
	a.capabilityRegistry.OnChanged(func() {
		if a.isClosing() {
			return
		}
		a.broadcast("_monkeyai/capabilities/changed", a.capabilitiesSnapshot())
		go a.sessions.Resources().Apply(context.Background())
	})
	a.sessions = session.NewManager(session.Deps{
		Reporting:    a.reporting,
		Capabilities: a.capabilities,
		Resources:    a.resources,
		// 解析被 404 拒绝后立即同步一次服务端目录，再把内存视图和账号目录刷到最新
		SyncCatalogs: func(ctx context.Context) {
			if a.configSync != nil {
				_ = a.configSync.Refresh(ctx)
			}
			a.sessions.Resources().RefreshCatalogs()
		},
		ModelsCatalog: a.modelsCatalog,
		Engine:        eng,
		Store:         a.store,
		Library:       a.library,
		Models:        a.models,
		Local:         a.local,
		ProfileDir:    opts.ProfileDir,
		Clients:       a.clients,
		APIKey: func() string {
			if a.configSync == nil {
				return ""
			}
			if key := a.configSync.Key(); key != nil {
				return key.APIKey
			}
			return ""
		},
		Log:          log,
		EnsureEngine: a.ensureEngine,
		Closing:      a.isClosing,
	})
	if a.configSync != nil {
		// 目录变了就让会话去应用，但不拖住目录刷新本身（TS 里是 void apply）
		a.configSync.OnChanged = func() { go a.sessions.ApplyConfigChange(context.Background()) }
		a.configSync.OnStatus = func() { a.broadcast("_monkeyai/config/changed", map[string]any{}) }
	}
	if a.resources != nil {
		// 资源目录变化：活动会话热更新；同步状态变化：设置页刷新；技能包状态：增量广播
		a.resources.OnChanged = func(kind string) {
			if !a.isClosing() {
				go a.sessions.Resources().Apply(context.Background())
			}
		}
		a.resources.OnStatus = func() {
			if !a.isClosing() {
				a.broadcast("_monkeyai/config/changed", map[string]any{})
			}
		}
		a.resources.Packages().Subscribe(func(notification configsync.PackagesChanged) {
			a.broadcast("_monkeyai/resources/skills/packages/changed", notification)
		})
	}
	if a.configSync != nil {
		a.configSync.Start()
	}
	a.registerMethods()
	a.reporting.Start()
	a.sessions.Resources().RefreshCatalogs()
	return a, nil
}

func itoa(value int) string {
	data, _ := json.Marshal(value)
	return string(data)
}

func (a *App) log(line string) {
	if a.opts.Log != nil {
		a.opts.Log(line)
	}
}

func (a *App) isClosing() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.closing
}

func (a *App) broadcast(method string, params any) { a.clients.Broadcast(method, params) }

// ensureEngine 启动引擎（只启动一次；失败后下次再试）。
func (a *App) ensureEngine(ctx context.Context) error {
	a.mu.Lock()
	if a.engineOnce != nil {
		pending := a.engineOnce
		a.mu.Unlock()
		<-pending.done
		return pending.err
	}
	pending := &engineStart{done: make(chan struct{})}
	a.engineOnce = pending
	a.mu.Unlock()
	info, err := a.engine.Start(ctx)
	if err == nil {
		a.log("engine ready: " + info.Name + " " + info.Version + " protocol " + info.ProtocolVersion)
		a.reporting.DeviceChanged()
	}
	a.mu.Lock()
	pending.err = err
	if err != nil && a.engineOnce == pending {
		a.engineOnce = nil
	}
	a.mu.Unlock()
	close(pending.done)
	return err
}

// restartEngine 重启引擎让新配置生效；有会话正在跑时拒绝。
func (a *App) restartEngine(ctx context.Context) error {
	if running := a.sessions.HasRunning(); running > 0 {
		return jsonrpc.InvalidParamsData(map[string]any{"reason": "sessions_running", "count": running})
	}
	a.engine.Stop()
	a.mu.Lock()
	a.engineOnce = nil
	a.mu.Unlock()
	a.sessions.ResetForRestart()
	return a.ensureEngine(ctx)
}

// Connect 接手一条通过检查的连接；page 为真表示它来自页面（握手带 Origin），之后不能自称能力进程。
func (a *App) Connect(ctx context.Context, transport jsonrpc.Transport, page bool) *jsonrpc.Conn {
	conn := jsonrpc.Serve(ctx, transport, a.router, func(closed *jsonrpc.Conn) { a.clients.Remove(closed) })
	a.clients.Add(conn)
	if page {
		a.clients.SetPage(conn)
	}
	return conn
}

// Shutdown 收尾：会话并发收尾并设总预算，落盘，停引擎，断开所有连接。
func (a *App) Shutdown(ctx context.Context) {
	a.mu.Lock()
	a.closing = true
	preparations := a.defaultSkillPreparations
	a.defaultSkillPreparations = map[string]*skillPreparation{}
	a.mu.Unlock()
	for _, preparation := range preparations {
		preparation.cancel()
	}
	if a.configSync != nil {
		a.configSync.Stop()
	}
	if a.billing != nil {
		a.billing.Stop()
	}
	if a.feedback != nil {
		a.feedback.Stop()
	}
	done := make(chan struct{})
	go func() {
		a.sessions.CloseAll(ctx)
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(closeSessionsTimeout):
	}
	a.store.FlushAll()
	a.engine.Stop()
	a.reporting.Stop()
	for _, client := range a.clients.All() {
		client.Close()
	}
}

// deleteSession 删除一个会话：引擎收尾、删本机目录、释放资源，再通知所有客户端。
func (a *App) deleteSession(ctx context.Context, id string, deleteWorkspace bool) error {
	for _, summary := range a.store.List() {
		if summary.Parent != nil && summary.Parent.SessionID == id {
			if err := a.deleteSession(ctx, summary.ID, deleteWorkspace); err != nil {
				return err
			}
		}
	}
	stored, err := a.store.Get(id)
	if err != nil {
		return err
	}
	if err := a.sessions.DeleteSession(ctx, id); err != nil {
		return err
	}
	// 能力没应答 released 也要把本机记录删干净：它另外会收到 session/deleted 广播
	var scope *session.CapabilityScope
	if stored != nil {
		scope = &session.CapabilityScope{ID: id, Cwd: stored.Cwd}
		if stored.Capabilities != nil {
			scope.Capabilities = *stored.Capabilities
		}
	}
	if err := a.capabilities.Revoke(ctx, id, true, scope); err != nil {
		a.log("capability release failed for " + id + ": " + err.Error())
	}
	if err := a.reporting.Deleted(id); err != nil {
		return err
	}
	if err := a.store.Delete(id); err != nil {
		return err
	}
	a.library.ForgetSession(id)
	_ = a.local.ForgetSessionDraft(id)
	if files, err := a.requireFiles(); err == nil {
		files.service.Forget(id)
	}
	if stored != nil {
		a.removeDefaultWorkspace(stored, deleteWorkspace)
	}
	a.broadcast("_monkeyai/session/deleted", map[string]any{"sessionId": id})
	return nil
}

// removeDefaultWorkspace：普通对话的工作区是 runtime 专为它建的 workspaces/chat-*；勾选后连文件一起删，否则只收空目录。
func (a *App) removeDefaultWorkspace(stored *store.SessionInfo, withFiles bool) {
	if stored.IsDefaultWorkspace == nil || !*stored.IsDefaultWorkspace || stored.Parent != nil || stored.Cwd == "" {
		return
	}
	cwd := filepath.Clean(stored.Cwd)
	if filepath.Dir(cwd) != filepath.Join(a.opts.ProfileDir, "workspaces") || !strings.HasPrefix(filepath.Base(cwd), "chat-") {
		return
	}
	for _, summary := range a.store.List() {
		if summary.ID != stored.ID && filepath.Clean(summary.Cwd) == cwd {
			return
		}
	}
	var err error
	if withFiles {
		err = os.RemoveAll(cwd)
	} else {
		err = os.Remove(cwd)
		if err != nil && (errors.Is(err, os.ErrNotExist) || isNotEmpty(err)) {
			err = nil
		}
	}
	if err != nil {
		a.log("session " + stored.ID + ": workspace " + cwd + " not removed: " + err.Error())
	}
}

func isNotEmpty(err error) bool {
	return strings.Contains(err.Error(), "directory not empty") || strings.Contains(err.Error(), "file exists")
}

// CredentialsHandoff 报出 init 交来的凭据有没有落盘（saved / unsaved）；没交时为空。
func (a *App) CredentialsHandoff() string { return a.handoff }
