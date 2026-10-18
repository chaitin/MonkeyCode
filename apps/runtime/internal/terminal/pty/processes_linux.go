//go:build linux

// [INPUT]: 依赖 Linux procfs 的进程编号和 stat 状态。
// [OUTPUT]: 返回非僵尸进程 PID，供关闭时再次核对终端会话归属。
// [POS]: Unix 进程枚举适配；退出中的进程不阻塞其他回收。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package pty

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

func liveProcessIDs() ([]int, error) {
	entries, err := os.ReadDir("/proc")
	if err != nil {
		return nil, err
	}
	pids := make([]int, 0, len(entries))
	for _, entry := range entries {
		pid, err := strconv.Atoi(entry.Name())
		if err != nil || pid <= 0 {
			continue
		}
		stat, err := os.ReadFile(filepath.Join("/proc", entry.Name(), "stat"))
		if err != nil {
			continue
		}
		end := strings.LastIndexByte(string(stat), ')')
		if end < 0 || len(stat) <= end+2 || stat[end+2] == 'Z' {
			continue
		}
		pids = append(pids, pid)
	}
	return pids, nil
}
