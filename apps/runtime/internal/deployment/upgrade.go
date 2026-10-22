// [INPUT]: 依赖既有安装记录、内嵌资源校验、系统服务和运行状态快照。
// [OUTPUT]: 自动准备、停止、切换和恢复原运行状态；中断后沿 pending 与重启标记继续。
// [POS]: 用户主动升级的事务；复用安装文件和状态查询，不重新登录或更换运行账号。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package deployment

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/bundledengine"
)

// Installed 只读安装归属；真正切换仍在 Upgrade 的排他锁内再次检查。
func (m *Manager) Installed(ctx context.Context) (*Record, error) {
	if err := m.System.Check(ctx); err != nil {
		return nil, err
	}
	record, err := m.readRecord()
	if err != nil {
		return nil, err
	}
	if record == nil || record.Active == nil || record.Removed {
		return nil, ErrNotInstalled
	}
	if _, err := m.System.Account(ctx, "", &record.Account); err != nil {
		return nil, err
	}
	if err := m.checkEntrypoints(record); err != nil {
		return nil, err
	}
	return record, nil
}

// InstalledExecutable 返回待恢复版本或活动版本；文件必须仍匹配管理员记录。
func (m *Manager) InstalledExecutable(record *Record) (string, error) {
	p := record.Active
	if record.Pending != nil {
		p = record.Pending
	}
	path := m.binary(*p)
	if err := bundledengine.VerifyFile(path, p.SHA256, p.Size); err != nil {
		return "", err
	}
	info, err := os.Lstat(path)
	if err != nil || !owned(info, os.Geteuid(), os.Getegid()) || info.Mode().Perm() != 0755 {
		return "", ErrConflict
	}
	return path, nil
}

func (m *Manager) Upgrade(ctx context.Context) error {
	if m.Bundle == nil {
		return bundledengine.ErrMissing
	}
	lock, err := m.lock(ctx)
	if err != nil {
		return err
	}
	defer lock.Release()
	record, err := m.Installed(ctx)
	if err != nil {
		return err
	}
	artifact, err := packageFile(m.Executable, m.Bundle.Info.Version)
	if err != nil {
		return err
	}
	if OlderVersion(artifact.Version, record.Active.Version) || record.Pending != nil && OlderVersion(artifact.Version, record.Pending.Version) {
		return ErrDowngrade
	}
	if *record.Active == artifact && record.Pending == nil && !record.RestartAfterUpgrade {
		m.event("up_to_date", Event{"version": artifact.Version})
		return nil
	}
	// 在旧服务仍可工作时解包并验证 runtime/OMA；坏包和磁盘写入失败不会先停服务。
	m.event("preparing_upgrade", Event{"version": artifact.Version})
	if err := m.stagePackage(artifact); err != nil {
		return err
	}
	env, err := m.environment(record.Account, false)
	if err != nil {
		return err
	}
	if err := bundledengine.VerifyFile(m.binary(*record.Active), record.Active.SHA256, record.Active.Size); err != nil {
		return err
	}
	state, err := m.System.Service(ctx, "state")
	if err != nil {
		return err
	}
	status, err := m.status(ctx, *record, m.binary(*record.Active), env)
	if err != nil {
		return err
	}
	wasRunning := activeService(state)
	if wasRunning {
		pid, err := m.System.Service(ctx, "pid")
		if err != nil || status.PID <= 0 || pid != strconv.Itoa(status.PID) || !status.Running {
			return ErrBusy
		}
	} else if status.Busy || status.Running {
		// 手动 serve 或授权命令占锁时，不能把它当作 systemd 的进程来终止。
		return ErrBusy
	}
	if wasRunning && *record.Active == artifact && record.Pending == nil {
		// 新进程已启动、但安装器尚未来得及清除恢复标记时，不再重启一次。
		record.RestartAfterUpgrade = false
		if err := m.saveRecord(record); err != nil {
			return err
		}
		m.event("upgraded", Event{"version": artifact.Version, "running": true})
		return m.waitOnline(ctx, *record, m.binary(artifact), env)
	}
	record.Pending = &artifact
	record.RestartAfterUpgrade = record.RestartAfterUpgrade || wasRunning
	if err := m.saveRecord(record); err != nil {
		return err
	}
	if wasRunning {
		m.event("stopping_for_upgrade", nil)
		if _, err := m.System.Service(ctx, "stop"); err != nil {
			return err
		}
	}
	status, err = m.status(ctx, *record, m.binary(*record.Active), env)
	if err != nil {
		return err
	}
	if status.Busy || status.Running {
		return ErrBusy
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	binary := m.binary(artifact)
	if err := m.writeUnit(record.Account, binary, env); err != nil {
		return err
	}
	if err := m.writeLink(binary, record); err != nil {
		return err
	}
	record.Active, record.Pending = &artifact, nil
	if err := m.saveRecord(record); err != nil {
		return err
	}
	if _, err := m.System.Service(ctx, "daemon-reload"); err != nil {
		return err
	}
	if !record.RestartAfterUpgrade {
		m.event("upgraded", Event{"version": artifact.Version, "running": false})
		return nil
	}
	if _, err := m.System.Service(ctx, "start"); err != nil {
		return err
	}
	if err := m.waitRunning(ctx, *record, binary, env); err != nil {
		return err
	}
	record.RestartAfterUpgrade = false
	if err := m.saveRecord(record); err != nil {
		return err
	}
	m.event("upgraded", Event{"version": artifact.Version, "running": true})
	return m.waitOnline(ctx, *record, binary, env)
}

func (m *Manager) waitRunning(ctx context.Context, record Record, binary string, env map[string]string) error {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	ticker := time.NewTicker(200 * time.Millisecond)
	defer ticker.Stop()
	for {
		status, err := m.status(ctx, record, binary, env)
		if err != nil {
			return err
		}
		pid, err := m.System.Service(ctx, "pid")
		if err != nil {
			return err
		}
		if status.Running && status.PID > 0 && pid == strconv.Itoa(status.PID) {
			return nil
		}
		state, err := m.System.Service(ctx, "state")
		if err != nil {
			return err
		}
		if state == "failed" {
			return errors.New("runtime_upgrade_start_failed")
		}
		select {
		case <-ctx.Done():
			return errors.New("runtime_upgrade_start_failed")
		case <-ticker.C:
		}
	}
}

// TemporaryUpdateDirectory 只在已有管理员配置根内暂存校验后的下载文件。
func (m *Manager) TemporaryUpdateDirectory() (string, error) {
	if err := controlledDirectory(m.Paths.Config, 0700, os.Geteuid(), os.Getegid()); err != nil {
		return "", err
	}
	return os.MkdirTemp(filepath.Clean(m.Paths.Config), ".upgrade-")
}
