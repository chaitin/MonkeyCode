/**
 * [INPUT]: 依赖内置成果交付、身份、设备绑定、持久操作、终端、上传、会话存储、知识库范围网关、引擎和配置同步。
 * [OUTPUT]: 提供 App 生命周期，引擎就绪时恢复模型请求日志偏好，记录终端、RPC 注册、后台上报、资源编目与设备服务的启动进度。会话上报使用账号 API，设备证明成功后唤醒待证明的上报。独立运行时的设备登记和执行资源等待设备证明。客户端从服务端品牌生成身份字符串。删除会话按元数据确定工作区，按系统错误码保留非空工作区。
 * [POS]: 组装运行时子系统，向设备发布服务注入构建版本。账号恢复状态变化时广播配置更新；计划库打开后才向会话注入定时工具，设备服务启动前开启派发。托管沿用 profile 凭据，独立模式分开执行数据与授权路径。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// Package app 是 runtime 的组合根：对客户端讲 ACP（JSON-RPC 方法路由），对内驱动引擎、存储与同步。
// 方法表以 packages/protocol/src/methods.ts 为准，契约套件（packages/contract）按金样核对每个方法的应答。
package app

import (
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/billing"
	"github.com/chaitin/MonkeyAI/runtime/internal/capability"
	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/httpserver"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/knowledge"
	"github.com/chaitin/MonkeyAI/runtime/internal/models"
	"github.com/chaitin/MonkeyAI/runtime/internal/operation"
	"github.com/chaitin/MonkeyAI/runtime/internal/remote"
	"github.com/chaitin/MonkeyAI/runtime/internal/reporting"
	"github.com/chaitin/MonkeyAI/runtime/internal/schedule"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	configsync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
	"github.com/chaitin/MonkeyAI/runtime/internal/terminal"
	"github.com/chaitin/MonkeyAI/runtime/internal/upload"
	"github.com/chaitin/MonkeyAI/runtime/internal/workspace"
)

// Version 由构建注入；契约金样里它被归一化成 <version>。
var Version = "0.1.0"

// ProtocolVersion 是 ACP 协议版本。
const ProtocolVersion = 1

// 关停时给会话收尾的总预算；加上引擎 stop 的 6s 必须小于宿主的 10s 强杀
const closeSessionsTimeout = 2500 * time.Millisecond

// Options 是组合根的依赖。
type Options struct {
	BotToken       string
	BotProjectRoot string
	MachineID      string
	Device         reporting.Device
	ScheduleZone   func() string // 托管桌面的当前 IANA 时区。
	ProfileDir     string
	CredentialsDir string
	DeploymentMode string
	ExecutionSeed  []byte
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
	skillDraftMu        sync.Mutex
	scheduleDeviceReady <-chan struct{}
	scheduleKey         string
	schedules           *schedule.Store
	stopSchedules       context.CancelFunc
	dispatchSchedules   func() error                  // 唤醒主管，等本次领取结束，不等待模型执行。
	scheduleWorkers     map[string]context.CancelFunc // 在退出账号时撤回本代次的后台输入。
	knowledge           *knowledge.Gateway
	terminals           *terminal.Manager
	terminalHTTPReady   bool
	reporting           *reporting.Service
	opts                Options
	router              *jsonrpc.Router
	store               *store.Store
	local               *store.LocalConfig
	identity            *identity.Identity
	deviceService       *remote.Service
	// handoff 是 init 交来的凭据有没有落盘：saved / unsaved；没交就是空。随 ready 报给宿主
	handoff              string
	api                  *controlplane.API
	configSync           *configsync.ConfigSync
	models               *models.Registry
	library              *session.Library
	engine               *engine.OhMyAgent
	clients              *session.Registry
	sessions             *session.Manager
	operations           *operation.Service
	uploads              *upload.Service
	directories          *workspace.DirectoryBrowser
	remoteCaps           *httpserver.RemoteCapabilities
	remoteCapsOnce       sync.Once
	remoteWrites         *jsonrpc.WriteBudget
	sessionReaders       map[string]readonlyQuery
	readSlots            chan struct{}
	interactionReadSlots chan struct{}
	resourceWriteSlots   chan struct{}
	capabilityWriteSlots chan struct{}
	capabilityWriteOnce  sync.Once
	configReads          bool
	resourceReaders      map[string]readonlyQuery
	files                *attachedFiles
	// capabilityRegistry 登记在线能力；capabilities 把它们装进会话
	capabilityRegistry *capability.Registry
	capabilities       *session.Capabilities
	// resources 是账号资源目录，resourceClient 读写服务端资源；billing / feedback 是控制面的记账与反馈。没登录时都为 nil
	resources      *configsync.ResourceSync
	resourceClient *controlplane.ResourceClient
	// design 是设计资源的控制面配置与短期 token 缓存；designBridge 只代理 catalog JSON/ZIP
	design       *controlplane.DesignResources
	designBridge *http.Client
	// onCredentialsChanged 在账号或凭据变化时执行，用于清空按账号派生的缓存
	onCredentialsChanged []func()
	authMu               sync.Mutex
	// 退出开始和结束时各推进一次。奇数表示正在退出，凭据交接只接受同一偶数代次。
	logoutEpoch   atomic.Uint64
	reloadPending atomic.Bool
	billing       *billing.Client
	feedback      *billing.Feedback
	// defaultSkillPreparations 是设置页刚勾上的默认技能在后台准备的任务
	defaultSkillPreparations map[string]*skillPreparation
	mu                       sync.Mutex
	deleting                 sync.Mutex
	summaryPrefsMu           sync.Mutex
	requestLoggingMu         sync.Mutex
	requestLoggingError      string
	closing                  bool
	engineOnce               *engineStart
	viewRev                  int64
}

type engineStart struct {
	done chan struct{}
	err  error
}

// New 建组合根并登记全部方法。
func New(opts Options) (_ *App, initErr error) {
	if opts.DeploymentMode == "" {
		opts.DeploymentMode = remote.DesktopManaged
	}
	clientID := identity.ClientID
	if opts.DeploymentMode == remote.Standalone {
		if opts.CredentialsDir == "" || filepath.Clean(opts.CredentialsDir) == filepath.Clean(opts.ProfileDir) ||
			len(opts.ExecutionSeed) != ed25519.SeedSize || opts.MachineID == "" || opts.ServerURL == "" || opts.UserID == "" || len(opts.Credentials) != 0 {
			return nil, errors.New("invalid_standalone_options")
		}
		clientID = identity.RuntimeClientID
	} else if opts.DeploymentMode != remote.DesktopManaged {
		return nil, errors.New("invalid_deployment_mode")
	}
	if opts.CredentialsDir == "" {
		opts.CredentialsDir = opts.ProfileDir
	}
	a := &App{opts: opts, router: jsonrpc.NewRouter()}
	log := a.log
	var accountAPI *controlplane.API
	var deviceReady chan struct{}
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
		a.identity = identity.New(identity.Options{ProfileDir: opts.CredentialsDir, ClientID: clientID, DataKey: opts.DataKey, ServerURL: opts.ServerURL, UserID: opts.UserID, Log: log})
		if handoff := identity.ParseHandoff(opts.Credentials); handoff != nil {
			if err := a.identity.Adopt(handoff); err == nil {
				a.handoff = "saved"
			}
		}
		a.api = controlplane.New(opts.ServerURL, func(ctx context.Context) (string, error) { return a.identity.AccessToken(ctx) })
		a.api.Log = log
		a.api.OnAccountChanged = func() { a.broadcast("_monkeyai/config/changed", map[string]any{}) }
		a.api.Rejected = a.identity.Rejected
		accountAPI = a.api
		if opts.DeploymentMode == remote.Standalone {
			// 执行资源和设备资料等待私钥证明。会话统计使用当前登录凭据独立上传。
			deviceReady = make(chan struct{})
			a.scheduleDeviceReady = deviceReady
			a.api = accountAPI.AfterReady(deviceReady)
		}
		a.billing = billing.NewClient(a.api, opts.UserID, log)
		a.feedback = billing.NewFeedback(a.api, opts.ClientVersion, opts.Platform, log)
		a.resources = configsync.NewResourceSync(configsync.ResourceOptions{ProfileDir: opts.ProfileDir, UserID: opts.UserID, API: a.api, Log: log})
		a.resourceClient = controlplane.NewResourceClient(a.api, opts.UserID)
		a.design = controlplane.NewDesignResources(a.api, opts.MachineID)
		a.designBridge = &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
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
	var skillTools func(string) *engine.MCPServer
	var engineEnv map[string]string
	if a.identity != nil && opts.MachineID != "" && opts.DeploymentMode == remote.DesktopManaged {
		skillTools = a.sessionSkillTools
		a.scheduleKey = newScheduleKey()
		engineEnv = map[string]string{"OHMYAGENT_DISABLE_CRON": "1"}
	}
	eng, err := engine.NewOhMyAgent(engine.Options{Bin: opts.EngineBin, ProfileDir: opts.ProfileDir, PermissionMode: mode, AdditionalDirectories: a.local.AdditionalDirectories, Env: engineEnv})
	if err != nil {
		return nil, err
	}
	a.engine = eng
	if a.api != nil && opts.MachineID != "" {
		device := opts.Device
		device.MachineID, device.DeviceName = opts.MachineID, opts.DeviceName
		device.ClientType, device.ClientVersion, device.RuntimeVersion = "desktop", opts.ClientVersion, Version
		if opts.DeploymentMode == remote.Standalone {
			device.ClientType = "runtime"
		}
		a.reporting, err = reporting.New(reporting.Options{ProfileDir: opts.ProfileDir, API: accountAPI, Device: device, DeviceReady: deviceReady, Log: log, EngineVersion: func() string {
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
	// 先撤回旧能力连接，再向界面广播；慢观察端不能延迟权限撤回。
	a.setupRemoteCapabilities()
	a.library.SetCapabilityExperts(a.capabilities.Experts)
	// 能力上下线：告诉所有客户端，已激活的会话经热更新拿到新的服务列表
	a.capabilityRegistry.OnChanged(func() {
		if a.isClosing() {
			return
		}
		a.broadcast("_monkeyai/capabilities/changed", a.capabilitiesSnapshot())
		go a.sessions.Resources().Apply(context.Background())
	})
	a.knowledge = knowledge.New(func(ctx context.Context, id string) (map[string]any, error) {
		if a.resourceClient == nil {
			return nil, errors.New("auth_required")
		}
		result, err := a.resourceClient.Knowledge(ctx, "get", map[string]any{"id": id})
		if err != nil {
			return nil, err
		}
		return result.(*controlplane.ResourceDetail).Resource, nil
	}, opts.UserID)
	a.registerDeliveries()
	a.openSchedules()
	var scheduleTools func(id string, adaptive, active bool) *engine.MCPServer
	if a.schedules != nil {
		defer func() {
			if initErr != nil {
				a.schedules.Close()
			}
		}()
		if a.scheduleKey == "" {
			a.scheduleKey = newScheduleKey()
		}
		scheduleTools = a.sessionScheduleTools
	}
	a.sessions = session.NewManager(session.Deps{
		ScheduleTools:    scheduleTools,
		SkillTools:       skillTools,
		ExpertCandidates: a.expertCandidates,
		Knowledge:        a.knowledge,
		Reporting:        a.reporting,
		Capabilities:     a.capabilities,
		Resources:        a.resources,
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
		Identity: func() string {
			if a.configSync != nil {
				if branding := a.configSync.Branding(); branding != nil {
					return productIdentityPrompt(branding.ProductName, branding.WorkspaceName)
				}
			}
			return productIdentityPrompt(controlplane.DefaultProductName, "")
		},
		Models:     a.models,
		Local:      a.local,
		ProfileDir: opts.ProfileDir,
		Clients:    a.clients,
		InteractionRPC: func(client session.Client) bool {
			return access.FromContext(client.Context()) != nil && a.clients.InteractionReplies(client)
		},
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
	a.operations = operation.New(opts.ProfileDir, opts.UserID)
	a.uploads, err = upload.New(upload.Options{ProfileDir: opts.ProfileDir, Workspace: a.WorkspaceCwd, Log: log})
	if err != nil {
		log("uploads unavailable: " + err.Error())
	}
	if a.configSync != nil {
		a.configSync.Start()
	}
	log("startup: setting up terminals")
	if err := a.setupTerminals(); err != nil {
		return nil, err
	}
	log("startup: registering RPC methods")
	a.registerMethods()
	log("startup: starting background reporting")
	a.reporting.Start()
	log("startup: refreshing local resource catalogs")
	a.sessions.Resources().RefreshCatalogs()
	if a.schedules != nil {
		a.startScheduleDispatcher(5*time.Second, make(chan struct{}, 2))
	}
	if a.api != nil && opts.MachineID != "" {
		log("startup: starting remote device service")
		signalReady := sync.OnceFunc(func() {
			if deviceReady != nil {
				close(deviceReady)
			}
		})
		a.deviceService = remote.NewService(remote.ServiceOptions{BindingOptions: remote.BindingOptions{
			ProfileDir: opts.ProfileDir, ServerURL: opts.ServerURL, UserID: opts.UserID,
			CredentialsDir: opts.CredentialsDir, DeploymentMode: opts.DeploymentMode, ExecutionSeed: opts.ExecutionSeed,
			MachineID: opts.MachineID, DeviceName: opts.DeviceName, DataKey: opts.DataKey,
			Discover: accountAPI.DiscoverRuntime, AccessToken: a.identity.AccessToken, Log: log,
			OnBound: func() {
				signalReady()
				a.reporting.DeviceBound()
			},
		}, RuntimeVersion: Version, Handlers: a.RemoteHandlers(), Revoke: accountAPI.RevokeDevice, Changed: func(remote.ServiceStatus) { go a.broadcast("_monkeyai/device/remote/changed", map[string]any{}) }})
		a.deviceService.Start()
	}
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
	// 创建、恢复和每次普通输入都会经过这里；不能只在引擎首次启动时取品牌。
	if a.configSync != nil {
		a.configSync.RefreshBranding(ctx)
	}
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
		a.restoreRequestLogging(ctx)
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
	return jsonrpc.ServePrepared(ctx, transport, a.router, func(closed *jsonrpc.Conn) { a.clients.Remove(closed) }, func(conn *jsonrpc.Conn) {
		a.clients.Add(conn)
		if page {
			a.clients.SetPage(conn)
		}
	})
}

// Shutdown 收尾：会话并发收尾并设总预算，落盘，停引擎，断开所有连接。
func (a *App) Shutdown(ctx context.Context) {
	a.mu.Lock()
	a.closing = true
	if a.stopSchedules != nil {
		a.stopSchedules()
	}
	preparations := a.defaultSkillPreparations
	a.defaultSkillPreparations = map[string]*skillPreparation{}
	a.mu.Unlock()
	terminalDone := make(chan struct{})
	go func() {
		defer close(terminalDone)
		if a.terminals != nil {
			deadline, cancel := context.WithTimeout(ctx, 3*time.Second)
			defer cancel()
			if err := a.terminals.Shutdown(deadline); err != nil {
				a.log("terminal shutdown: terminal_cleanup_failed")
			}
		}
	}()
	if a.deviceService != nil {
		a.deviceService.Close()
	}
	if a.uploads != nil {
		a.uploads.Close()
	}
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
	shutdown, stop := context.WithTimeout(ctx, closeSessionsTimeout)
	defer stop()
	go func() {
		if a.operations != nil {
			a.operations.Close(shutdown)
		}
		a.sessions.CloseAll(shutdown)
		close(done)
	}()
	select {
	case <-done:
	case <-shutdown.Done():
	}
	select {
	case <-terminalDone:
	case <-ctx.Done():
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
	return a.deleteSessionWithResult(ctx, id, deleteWorkspace, false)
}

func (a *App) deleteSessionWithResult(ctx context.Context, id string, deleteWorkspace, strict bool) error {
	a.deleting.Lock()
	defer a.deleting.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	return a.deleteSessionTree(ctx, id, deleteWorkspace, strict)
}

func (a *App) deleteSessionTree(ctx context.Context, id string, deleteWorkspace, strict bool) error {
	if a.terminals != nil {
		if err := a.terminals.BeginDelete(ctx, id); err != nil {
			return terminalError(err)
		}
	}
	for _, summary := range a.store.List() {
		if summary.Parent != nil && summary.Parent.SessionID == id {
			if err := a.deleteSessionTree(ctx, summary.ID, deleteWorkspace, strict); err != nil {
				return err
			}
		}
	}
	stored, err := a.store.Metadata(id)
	if err != nil {
		return err
	}
	if strict && stored == nil {
		return nil
	}
	remove := a.sessions.DeleteSession
	if strict {
		remove = a.sessions.DeleteSessionForOperation
	}
	if err := remove(ctx, id); err != nil {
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
	if strict && stored != nil {
		if err := a.removeDefaultWorkspace(stored, deleteWorkspace); err != nil {
			return err
		}
	}
	if err := a.store.Delete(id); err != nil {
		return err
	}
	if a.terminals != nil {
		a.terminals.Forget(id)
	}
	a.library.ForgetSession(id)
	_ = a.local.ForgetSessionDraft(id)
	if files, err := a.requireFiles(); err == nil {
		files.service.Forget(id)
	}
	if stored != nil && !strict {
		_ = a.removeDefaultWorkspace(stored, deleteWorkspace)
	}
	a.broadcast("_monkeyai/session/deleted", map[string]any{"sessionId": id})
	return nil
}

// removeDefaultWorkspace：普通对话的工作区是 runtime 专为它建的 workspaces/chat-*；勾选后连文件一起删，否则只收空目录。
func (a *App) removeDefaultWorkspace(stored *store.SessionInfo, withFiles bool) error {
	if stored.IsDefaultWorkspace == nil || !*stored.IsDefaultWorkspace || stored.Parent != nil || stored.Cwd == "" {
		return nil
	}
	cwd := filepath.Clean(stored.Cwd)
	if filepath.Dir(cwd) != filepath.Join(a.opts.ProfileDir, "workspaces") || !strings.HasPrefix(filepath.Base(cwd), "chat-") {
		return nil
	}
	for _, summary := range a.store.List() {
		if summary.ID != stored.ID && filepath.Clean(summary.Cwd) == cwd {
			return nil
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
	return err
}

// CredentialsHandoff 报出 init 交来的凭据有没有落盘（saved / unsaved）；没交时为空。
func (a *App) CredentialsHandoff() string { return a.handoff }
