//go:build darwin

// [INPUT]: 依赖 Darwin 的 kern.proc.all 内核进程快照。
// [OUTPUT]: 返回仍存活的 PID，供关闭时再次核对终端会话归属。
// [POS]: Unix 进程枚举适配；不执行用户 PATH 中的外部程序。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package pty

import "golang.org/x/sys/unix"

func liveProcessIDs() ([]int, error) {
	processes, err := unix.SysctlKinfoProcSlice("kern.proc.all")
	if err != nil {
		return nil, err
	}
	const zombie = 5 // Darwin sys/proc.h 的 SZOMB。
	pids := make([]int, 0, len(processes))
	for _, p := range processes {
		if p.Proc.P_stat != zombie && p.Proc.P_pid > 0 {
			pids = append(pids, int(p.Proc.P_pid))
		}
	}
	return pids, nil
}
