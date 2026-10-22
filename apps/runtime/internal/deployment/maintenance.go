// [INPUT]: 依赖 systemd 状态、主 PID 与同一安装的运行快照。
// [OUTPUT]: 核验待维护进程归属，供升级和卸载共用。
// [POS]: 自动停机的准入边界；手动进程占锁时拒绝维护。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package deployment

import (
	"context"
	"strconv"
)

func (m *Manager) managedService(ctx context.Context, record Record, binary string, env map[string]string) (bool, error) {
	state, err := m.System.Service(ctx, "state")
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
