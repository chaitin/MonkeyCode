// [INPUT]: 依赖内嵌发行资源、系统监督适配、账号子命令与安装文件锁。
// [OUTPUT]: 提供 Linux 安装、恢复、卸载与管理员权限错误；首次选择 systemd 或手动启动，区分安装、授权与上线。
// [POS]: 独立安装事务；运行账号拥有执行数据，安装管理员写入记录与程序。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package deployment

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/bundledengine"
	"github.com/chaitin/MonkeyAI/runtime/internal/filelock"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/installation"
	"github.com/chaitin/MonkeyAI/runtime/internal/tunnel"
)

const ServiceName = "monkeyai-runtime"

var (
	ErrRequiresRoot = errors.New("installation_requires_root")
	ErrBusy         = errors.New("installation_busy")
	ErrConflict     = errors.New("installation_target_conflict")
	ErrNotInstalled = errors.New("runtime_not_installed")
	ErrPending      = errors.New("runtime_installation_pending")
	ErrDowngrade    = errors.New("runtime_downgrade_not_supported")
)

type Paths struct{ Program, Config, State, Unit, Link string }

func DefaultPaths() Paths {
	return Paths{Program: "/opt/monkeyai-runtime", Config: "/etc/monkeyai-runtime", State: "/var/lib/monkeyai-runtime", Unit: "/etc/systemd/system/monkeyai-runtime.service", Link: "/usr/local/bin/monkeyai-runtime"}
}

type Account struct {
	Name  string `json:"name"`
	UID   int    `json:"uid"`
	GID   int    `json:"gid"`
	Home  string `json:"home"`
	Shell string `json:"shell"`
}
type Target struct {
	Server   string `json:"server"`
	ServerID string `json:"serverId,omitempty"`
	UserID   string `json:"userId,omitempty"`
}
type Package struct {
	Version string `json:"version"`
	SHA256  string `json:"sha256"`
	Size    int64  `json:"size"`
}
type Record struct {
	Schema              int      `json:"schema"`
	ServiceMode         string   `json:"serviceMode"`
	Account             Account  `json:"account"`
	Target              Target   `json:"target"`
	Active              *Package `json:"active,omitempty"`
	Pending             *Package `json:"pending,omitempty"`
	Removed             bool     `json:"removed,omitempty"`
	RestartAfterUpgrade bool     `json:"restartAfterUpgrade,omitempty"`
}
type Status struct {
	PID        int                   `json:"pid,omitempty"`
	MachineID  string                `json:"machineId"`
	Account    *installation.Account `json:"account,omitempty"`
	Authorized bool                  `json:"authorized"`
	Running    bool                  `json:"running"`
	Busy       bool                  `json:"busy"`
	Reason     string                `json:"reason,omitempty"`
	Remote     *struct {
		Phase  string `json:"phase"`
		Reason string `json:"reason"`
	} `json:"remote,omitempty"`
}
type Event map[string]any
type Emit func(Event)

// System 只抽象系统账号、子进程和监督器；文件事务在本包内真实执行。
type System interface {
	Check(context.Context) error
	ServiceAvailable(context.Context) (bool, error)
	Account(context.Context, string, *Account) (Account, error)
	Service(context.Context, string) (string, error)
	Run(context.Context, Account, string, []string, map[string]string, Emit) (json.RawMessage, error)
	Foreground(context.Context, Account, string, []string, map[string]string) error
}

type Manager struct {
	Paths         Paths
	System        System
	Bundle        *bundledengine.Bundle
	Executable    string
	Emit          Emit
	OnlineTimeout time.Duration
}
type Options struct {
	Target                   Target
	Name                     string
	RunAs                    string
	InstallOnly, Reauthorize bool
}

func New(bundle *bundledengine.Bundle, executable string, emit Emit) *Manager {
	paths := DefaultPaths()
	return &Manager{Paths: paths, System: newSystem(paths), Bundle: bundle, Executable: executable, Emit: emit, OnlineTimeout: 120 * time.Second}
}

func (m *Manager) event(stage string, fields Event) {
	if fields == nil {
		fields = Event{}
	}
	fields["event"] = stage
	if m.Emit != nil {
		m.Emit(fields)
	}
}

func (m *Manager) packageDir(p Package) string {
	return filepath.Join(m.Paths.Program, "versions", p.Version+"-"+p.SHA256[:12])
}
func (m *Manager) binary(p Package) string { return filepath.Join(m.packageDir(p), "monkeyai-runtime") }

func (m *Manager) lock(ctx context.Context) (*filelock.Lock, error) {
	if err := m.System.Check(ctx); err != nil {
		return nil, err
	}
	if err := controlledDirectory(m.Paths.Config, 0700, os.Geteuid(), os.Getegid()); err != nil {
		return nil, err
	}
	lock, err := filelock.TryLock(filepath.Join(m.Paths.Config, "install.lock"))
	if errors.Is(err, filelock.ErrBusy) {
		return nil, ErrBusy
	}
	return lock, err
}

func (m *Manager) Setup(ctx context.Context, options Options) error {
	if m.Bundle == nil {
		return bundledengine.ErrMissing
	}
	if !options.InstallOnly {
		server, err := identity.NormalizeServerURL(options.Target.Server)
		if err != nil {
			return err
		}
		options.Target.Server = server
		if options.Target.ServerID != "" && !tunnel.ValidUUID(options.Target.ServerID) || options.Target.UserID != "" && !tunnel.ValidUUID(options.Target.UserID) {
			return ErrConflict
		}
	}
	lock, err := m.lock(ctx)
	if err != nil {
		return err
	}
	defer lock.Release()
	record, err := m.readRecord()
	if err != nil {
		return err
	}
	if options.InstallOnly && record != nil {
		return ErrConflict
	}
	if record != nil && !targetMatches(record.Target, options.Target) {
		return ErrConflict
	}
	if record != nil && (record.Active != nil && OlderVersion(m.Bundle.Info.Version, record.Active.Version) || record.Pending != nil && OlderVersion(m.Bundle.Info.Version, record.Pending.Version)) {
		return ErrDowngrade
	}
	if err := m.checkEntrypoints(record); err != nil {
		return err
	}
	mode, err := m.installationMode(ctx, record)
	if err != nil {
		return err
	}
	var expected *Account
	if record != nil {
		expected = &record.Account
	}
	account, err := m.System.Account(ctx, options.RunAs, expected)
	if err != nil {
		return err
	}
	if record == nil {
		record = &Record{Schema: 1, ServiceMode: mode, Account: account, Target: options.Target}
		if err := m.saveRecord(record); err != nil {
			return err
		}
	}
	if account != record.Account {
		return ErrConflict
	}
	for _, path := range []string{m.Paths.State} {
		if err := controlledDirectory(path, 0700, account.UID, account.GID); err != nil {
			return err
		}
	}
	if err := m.ensureMaintenanceLock(account); err != nil {
		return err
	}
	environment, err := m.environment(account, true)
	if err != nil {
		return err
	}
	artifact, err := packageFile(m.Executable, m.Bundle.Info.Version)
	if err != nil {
		return err
	}
	state, err := m.serviceState(ctx, record)
	if err != nil {
		return err
	}
	if record.Active != nil && !record.Removed {
		status, err := m.status(ctx, *record, m.binary(*record.Active), environment)
		if err != nil {
			return err
		}
		if status.Busy || status.Running || activeService(state) {
			if record.ServiceMode == ServiceSystemd && !options.Reauthorize && *record.Active == artifact && record.Pending == nil && !record.Removed && status.Running && m.unitMatches(account, m.binary(artifact)) {
				return m.waitOnline(ctx, *record, m.binary(artifact), environment)
			}
			return ErrBusy
		}
	} else if activeService(state) {
		return ErrBusy
	}
	// 完整包准备好后才替换检查点；旧待切换版本的入口不能失去对应记录。
	binary := m.binary(artifact)
	if err := m.stagePackage(artifact); err != nil {
		return err
	}
	maintenance, err := m.acquireMaintenanceLock()
	if err != nil {
		return err
	}
	err = m.preparePending(record, artifact)
	maintenance.Release()
	if err != nil {
		return err
	}
	m.event("installed", Event{"version": artifact.Version, "path": binary, "runAs": account.Name, "home": account.Home})
	if !options.InstallOnly {
		status, err := m.status(ctx, *record, binary, environment)
		if err != nil {
			return err
		}
		if status.Busy || status.Running {
			return ErrBusy
		}
		if status.Account != nil && !targetMatches(Target{status.Account.ServerURL, status.Account.ServerID, status.Account.UserID}, options.Target) {
			return ErrConflict
		}
		if !status.Authorized || options.Reauthorize {
			args := []string{"login", "--device-code", "--state-dir", m.Paths.State, "--server", options.Target.Server}
			serverID, userID := options.Target.ServerID, options.Target.UserID
			if serverID == "" {
				serverID = record.Target.ServerID
			}
			if userID == "" {
				userID = record.Target.UserID
			}
			if serverID != "" {
				args = append(args, "--server-id", serverID)
			}
			if userID != "" {
				args = append(args, "--user", userID)
			}
			if options.Name != "" {
				args = append(args, "--name", options.Name)
			}
			progress := func(event Event) {
				if m.Emit != nil && event["event"] == "authorize" {
					m.Emit(event)
				}
			}
			if _, err := m.System.Run(ctx, account, binary, args, environment, progress); err != nil {
				return err
			}
			status, err = m.status(ctx, *record, binary, environment)
			if err != nil {
				return err
			}
		}
		if !status.Authorized || status.Account == nil || !tunnel.ValidUUID(status.MachineID) {
			return ErrPending
		}
		confirmed := Target{status.Account.ServerURL, status.Account.ServerID, status.Account.UserID}
		if !targetMatches(confirmed, options.Target) || !targetMatches(confirmed, record.Target) {
			return ErrConflict
		}
		record.Target = confirmed
		m.event("authorized", Event{"machineId": status.MachineID, "serverId": confirmed.ServerID, "userId": confirmed.UserID})
	}
	if err := m.installEntrypoints(ctx, record, binary, environment); err != nil {
		return err
	}
	record.Active, record.Pending, record.Removed = &artifact, nil, false
	record.RestartAfterUpgrade = false
	if err := m.saveRecord(record); err != nil {
		return err
	}
	if record.ServiceMode == ServiceManual {
		return m.reportManual(ctx, "done", record, binary, environment)
	}
	if options.InstallOnly {
		m.event("done", Event{"installed": true, "authorized": false, "online": false})
		return nil
	}
	if _, err := m.System.Service(ctx, "enable"); err != nil {
		return err
	}
	if _, err := m.System.Service(ctx, "start"); err != nil {
		return err
	}
	return m.waitOnline(ctx, *record, binary, environment)
}

func targetMatches(actual, expected Target) bool {
	return (actual.Server == "" || expected.Server == "" || actual.Server == expected.Server) &&
		(actual.ServerID == "" || expected.ServerID == "" || actual.ServerID == expected.ServerID) &&
		(actual.UserID == "" || expected.UserID == "" || actual.UserID == expected.UserID)
}

func activeService(state string) bool {
	return state != "inactive" && state != "failed" && state != "not-found"
}

func (m *Manager) status(ctx context.Context, record Record, binary string, env map[string]string) (Status, error) {
	data, err := m.System.Run(ctx, record.Account, binary, []string{"status", "--state-dir", m.Paths.State}, env, nil)
	if err != nil {
		if err.Error() == "installation_not_initialized" {
			return Status{}, nil
		}
		return Status{}, err
	}
	var status Status
	if json.Unmarshal(data, &status) != nil {
		return status, errors.New("invalid_runtime_status")
	}
	return status, nil
}

// InstalledStatus 不持有运行锁；管理员以服务账号查询，避免直接读取另一 UID 的秘密。
func (m *Manager) InstalledStatus(ctx context.Context) (Status, error) {
	if err := m.System.Check(ctx); err != nil {
		return Status{}, err
	}
	record, err := m.readRecord()
	if err != nil {
		return Status{}, err
	}
	if record == nil {
		return Status{}, ErrNotInstalled
	}
	if _, err := m.System.Account(ctx, "", &record.Account); err != nil {
		return Status{}, err
	}
	env, err := m.environment(record.Account, false)
	if err != nil {
		return Status{}, err
	}
	return m.status(ctx, *record, m.Executable, env)
}

func (m *Manager) waitOnline(ctx context.Context, record Record, binary string, env map[string]string) error {
	deadline := time.NewTimer(m.OnlineTimeout)
	defer deadline.Stop()
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	m.event("connecting", nil)
	for {
		status, err := m.status(ctx, record, binary, env)
		if err != nil {
			return err
		}
		if status.Running && status.Remote != nil && status.Remote.Phase == "online" {
			m.event("done", Event{"installed": true, "authorized": status.Authorized, "online": true, "machineId": status.MachineID, "serverId": record.Target.ServerID, "userId": record.Target.UserID, "version": record.Active.Version})
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-deadline.C:
			m.event("pending", Event{"installed": true, "authorized": status.Authorized, "online": false, "reason": status.Reason})
			return ErrPending
		case <-tick.C:
		}
	}
}

// Uninstall 自动停止已确认归属的服务；默认保留数据，purge 清除状态与配置。
func (m *Manager) Uninstall(ctx context.Context, purge bool) error {
	if m.Bundle == nil {
		return bundledengine.ErrMissing
	}
	lock, err := m.lock(ctx)
	if err != nil {
		return err
	}
	defer lock.Release()
	record, err := m.readRecord()
	if err != nil {
		return err
	}
	if record == nil {
		return ErrNotInstalled
	}
	if _, err := m.System.Account(ctx, "", &record.Account); err != nil {
		return err
	}
	if err := m.checkEntrypoints(record); err != nil {
		return err
	}
	if _, err := m.installationMode(ctx, record); err != nil {
		return err
	}
	if err := m.ensureMaintenanceLock(record.Account); err != nil {
		return err
	}
	if purge {
		info, err := os.Lstat(m.Paths.State)
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		if err == nil && (!info.IsDir() || info.Mode()&os.ModeSymlink != 0 || !owned(info, record.Account.UID, record.Account.GID)) {
			return conflict(m.Paths.State, "待删除的状态目录与安装账号归属不一致")
		}
	}
	env, err := m.environment(record.Account, false)
	if err != nil {
		return err
	}
	artifact, err := packageFile(m.Executable, m.Bundle.Info.Version)
	if err != nil {
		return err
	}
	if err := m.stageRuntime(artifact); err != nil {
		return err
	}
	binary := m.binary(artifact)
	running, err := m.managedService(ctx, *record, binary, env)
	if err != nil {
		return err
	}
	if running {
		m.event("stopping_for_uninstall", nil)
		if _, err := m.System.Service(ctx, "stop"); err != nil {
			return err
		}
	}
	status, err := m.status(ctx, *record, binary, env)
	if err != nil {
		return err
	}
	if status.Busy || status.Running {
		return ErrBusy
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if status.Account != nil {
		if _, err := m.System.Run(ctx, record.Account, binary, []string{"logout", "--state-dir", m.Paths.State}, env, nil); err != nil {
			return err
		}
	}
	// logout 自己持锁；它结束后再取得同一维护锁，覆盖所有删除步骤。
	maintenance, err := m.acquireMaintenanceLock()
	if err != nil {
		return err
	}
	defer maintenance.Release()
	paths := []string{m.Paths.Link}
	if record.ServiceMode == ServiceSystemd {
		if _, err := os.Lstat(m.Paths.Unit); err == nil {
			if _, err := m.System.Service(ctx, "disable"); err != nil {
				return err
			}
		} else if !errors.Is(err, os.ErrNotExist) {
			return err
		}
		paths = append(paths, m.Paths.Unit)
	}
	for _, path := range paths {
		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	if record.ServiceMode == ServiceSystemd {
		if _, err := m.System.Service(ctx, "daemon-reload"); err != nil {
			return err
		}
	}
	record.Removed = true
	if err := m.saveRecord(record); err != nil {
		return err
	}
	// Linux 允许删除正在执行的程序；保留管理员记录以恢复原服务账号与身份。
	if err := os.RemoveAll(m.Paths.Program); err != nil {
		return err
	}
	// 外部工作区不在这些固定目录内；RemoveAll 不跟随内部的符号链接。
	if purge {
		for _, path := range []string{m.Paths.State} {
			info, err := os.Lstat(path)
			if err != nil && !errors.Is(err, os.ErrNotExist) {
				return err
			}
			if err == nil && (!info.IsDir() || info.Mode()&os.ModeSymlink != 0) {
				return ErrConflict
			}
			if err := os.RemoveAll(path); err != nil {
				return err
			}
		}
		if err := m.purgeConfiguration(); err != nil {
			return err
		}
	}
	m.event("uninstalled", Event{"dataPreserved": !purge, "remoteRevocation": "attempted"})
	return nil
}

// 锁文件必须保留同一个 inode；删除它会让两个安装器同时取得不同的锁。
func (m *Manager) purgeConfiguration() error {
	entries, err := os.ReadDir(m.Paths.Config)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if entry.Name() == "install.lock" || entry.Name() == "install.json" {
			continue
		}
		if err := os.RemoveAll(filepath.Join(m.Paths.Config, entry.Name())); err != nil {
			return err
		}
	}
	// 最后删除记录；此前失败时仍可用下载的安装程序继续卸载。
	if err := os.Remove(filepath.Join(m.Paths.Config, "install.json")); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return syncDirectory(m.Paths.Config)
}

func ErrorCode(err error) int {
	if err == nil {
		return 0
	}
	if errors.Is(err, ErrPending) {
		return 3
	}
	if errors.Is(err, ErrBusy) || errors.Is(err, filelock.ErrBusy) || errors.Is(err, ErrConflict) {
		return 4
	}
	return 1
}

func (t Target) String() string { return fmt.Sprintf("%s (%s)", t.Server, t.UserID) }
