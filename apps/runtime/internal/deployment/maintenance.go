// [INPUT]: 依赖 systemd 状态、运行快照、目录外维护锁与安装账号。
// [OUTPUT]: 按托管方式核验进程；手动运行占用时拒绝维护，稳定锁覆盖升级、卸载和独立命令。
// [POS]: 自动维护边界；运行命令与安装器使用同一稳定锁，锁文件不被 purge 删除。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package deployment

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strconv"

	"github.com/chaitin/MonkeyAI/runtime/internal/filelock"
	"github.com/chaitin/MonkeyAI/runtime/internal/installation"
)

// 系统安装的锁位于管理员拥有的父目录，运行账号可打开但不能替换目录项。
func (m *Manager) ensureMaintenanceLock(account Account) error {
	if state, err := os.Lstat(m.Paths.State); err == nil {
		if !state.IsDir() || !owned(state, account.UID, account.GID) {
			return conflict(m.Paths.State, "状态目录与安装账号归属不一致")
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	path := installation.MaintenanceLockPath(m.Paths.State)
	parent, err := os.Lstat(filepath.Dir(path))
	if err != nil {
		return err
	}
	if !parent.IsDir() || parent.Mode().Perm()&0022 != 0 || !owned(parent, os.Geteuid(), os.Getegid()) {
		return conflict(filepath.Dir(path), "维护锁父目录须归安装管理员所有且不可由其他用户写入")
	}
	file, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
	if err == nil {
		if err := file.Close(); err != nil {
			return err
		}
	} else if !errors.Is(err, os.ErrExist) {
		return err
	}
	info, err := os.Lstat(path)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Size() != 0 {
		return conflict(path, "维护锁必须是空的普通文件")
	}
	if owned(info, account.UID, account.GID) && info.Mode().Perm() == 0600 {
		return nil
	}
	lock, err := m.acquireMaintenanceLock()
	if err != nil {
		return err
	}
	defer lock.Release()
	// purge 后重新选择账号时只调整这个空锁，不移动任何旧数据。
	if err := os.Chown(path, account.UID, account.GID); err != nil {
		return err
	}
	return os.Chmod(path, 0600)
}

func (m *Manager) acquireMaintenanceLock() (*filelock.Lock, error) {
	lock, err := filelock.TryLock(installation.MaintenanceLockPath(m.Paths.State))
	if errors.Is(err, filelock.ErrBusy) {
		return nil, ErrBusy
	}
	return lock, err
}

func (m *Manager) managedService(ctx context.Context, record Record, binary string, env map[string]string) (bool, error) {
	state, err := m.serviceState(ctx, &record)
	if err != nil {
		return false, err
	}
	status, err := m.status(ctx, record, binary, env)
	if err != nil {
		return false, err
	}
	running := activeService(state)
	if running {
		pid, err := m.System.Service(ctx, "pid")
		if err != nil {
			return false, err
		}
		if status.PID <= 0 || pid != strconv.Itoa(status.PID) || !status.Running {
			return false, ErrBusy
		}
	} else if status.Busy || status.Running {
		return false, ErrBusy
	}
	return running, nil
}
