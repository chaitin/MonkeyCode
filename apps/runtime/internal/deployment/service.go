// [INPUT]: 依赖安装记录、系统服务探测、受管文件和选定用户的执行能力。
// [OUTPUT]: 固定首次托管方式，按调用者生成维护与启动命令，持安装锁完成前台运行。
// [POS]: 安装与服务监督的边界；已有 systemd 安装不自动降级，手动模式不控制外部进程。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package deployment

import (
	"context"
	"errors"
	"os"
)

const (
	ServiceSystemd = "systemd"
	ServiceManual  = "manual"
)

// StartCommand 使用固定安装入口，避免用户复制下载目录中的旧版本路径。
func (m *Manager) StartCommand() string {
	return AdminCommand(shellQuote(m.Paths.Link) + " run")
}

// AdminCommand 返回安装终端中可执行的命令；调用方负责为命令参数加引号。
func AdminCommand(command string) string {
	if caller := os.Getenv("SUDO_USER"); caller != "" && caller != "root" {
		return "sudo " + command
	}
	return command
}

func (m *Manager) installationMode(ctx context.Context, record *Record) (string, error) {
	if record != nil && record.ServiceMode == ServiceManual {
		return ServiceManual, nil
	}
	available, err := m.System.ServiceAvailable(ctx)
	if err != nil {
		return "", err
	}
	if available {
		return ServiceSystemd, nil
	}
	if record != nil {
		return "", errors.New("systemd_required")
	}
	return ServiceManual, nil
}

func (m *Manager) serviceState(ctx context.Context, record *Record) (string, error) {
	if record.ServiceMode == ServiceManual {
		return "inactive", nil
	}
	return m.System.Service(ctx, "state")
}

func (m *Manager) installEntrypoints(ctx context.Context, record *Record, binary string, env map[string]string) error {
	if record.ServiceMode == ServiceSystemd {
		if err := m.writeUnit(record.Account, binary, env); err != nil {
			return err
		}
	}
	if err := m.writeLink(binary, record); err != nil {
		return err
	}
	if record.ServiceMode == ServiceSystemd {
		_, err := m.System.Service(ctx, "daemon-reload")
		return err
	}
	return nil
}

func (m *Manager) reportManual(ctx context.Context, stage string, record *Record, binary string, env map[string]string) error {
	status, err := m.status(ctx, *record, binary, env)
	if err != nil {
		return err
	}
	m.event(stage, Event{"installed": true, "authorized": status.Authorized, "online": false, "running": false,
		"serviceMode": ServiceManual, "startCommand": m.StartCommand(),
		"runAs": record.Account.Name, "machineId": status.MachineID, "serverId": record.Target.ServerID,
		"userId": record.Target.UserID, "version": record.Active.Version})
	return nil
}

// RunForeground 的安装锁覆盖子进程整个生命周期，避免启动检查与维护之间出现空窗。
func (m *Manager) RunForeground(ctx context.Context) error {
	lock, err := m.lock(ctx)
	if err != nil {
		return err
	}
	defer lock.Release()
	record, err := m.Installed(ctx)
	if err != nil {
		return err
	}
	if record.ServiceMode != ServiceManual {
		return errors.New("runtime_service_managed")
	}
	if record.Pending != nil || record.RestartAfterUpgrade {
		return errors.New("runtime_upgrade_incomplete")
	}
	binary, err := m.InstalledExecutable(record)
	if err != nil {
		return err
	}
	if err := m.ensureMaintenanceLock(record.Account); err != nil {
		return err
	}
	env, err := m.environment(record.Account, false)
	if err != nil {
		return err
	}
	status, err := m.status(ctx, *record, binary, env)
	if err != nil {
		return err
	}
	if status.Running || status.Busy {
		return ErrBusy
	}
	return m.System.Foreground(ctx, record.Account, binary, []string{"serve", "--state-dir", m.Paths.State}, env)
}
