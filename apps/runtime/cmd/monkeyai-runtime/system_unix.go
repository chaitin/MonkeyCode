//go:build !windows

// [INPUT]: 依赖操作系统 uname，不执行外部命令。
// [OUTPUT]: 返回独立 runtime 上报所需的内核版本。
// [POS]: 无 Desktop 环境的最小系统资料采集。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package main

import "golang.org/x/sys/unix"

func systemVersion() string {
	var info unix.Utsname
	if unix.Uname(&info) != nil {
		return "unknown"
	}
	var result []byte
	for _, value := range info.Release {
		if value == 0 || len(result) == 64 {
			break
		}
		result = append(result, byte(value))
	}
	if len(result) == 0 {
		return "unknown"
	}
	return string(result)
}
