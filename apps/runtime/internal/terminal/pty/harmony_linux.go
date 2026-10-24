//go:build linux

// [INPUT]: 依赖内核 uname 的 sysname。
// [OUTPUT]: 在鸿蒙内核上返回可用的交互 shell 路径，其他 Linux 返回空。
// [POS]: 平台默认值；与读取路径共用同一个内核判断，避免两处结论不一致。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package pty

// OhosShell 返回鸿蒙的 shell 路径。用 /system/bin/sh 而不是 /bin/sh：/bin 是指向
// /system/bin 的软链，但目录权限 drwxr-x--x，沙箱进程连列目录都读不了。
func OhosShell() string {
	if IsHarmonyOS() {
		return "/system/bin/sh"
	}
	return ""
}
