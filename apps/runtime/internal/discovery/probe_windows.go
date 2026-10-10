//go:build windows

/**
 * [INPUT]: 依赖 Windows 进程属性、管道错误与 PATHEXT。
 * [OUTPUT]: 提供 Windows 子进程控制和可执行文件判定。
 * [POS]: MCP 探测的平台边界；隐藏控制台并按子进程环境查找命令。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package discovery

import (
	"errors"
	"io/fs"
	"os"
	"os/exec"
	"strings"
	"syscall"
)

// 探测子进程在 Windows 上的做法：不弹控制台窗口；没有 SIGTERM 和进程组信号，只能结束子进程本身（与 Node 相同）。

// envNamesFoldCase：Windows 的环境变量名不分大小写，PATH 在那里通常写作 Path。
var envNamesFoldCase = true

const (
	// createNoWindow 是 libuv 在 windowsHide 且三路标准流都不继承时加上的 CREATE_NO_WINDOW：控制台程序不开窗口
	createNoWindow = 0x08000000
	// errorNoData 是往读端已关闭的管道写时的错误（ERROR_NO_DATA，"The pipe is being closed."）
	errorNoData syscall.Errno = 232
)

// configureProcess 同 SDK 的 windowsHide：图形界面拉起的运行时启动控制台程序时不弹黑窗。
func configureProcess(command *exec.Cmd) {
	command.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: createNoWindow}
}

// terminateProcess：Windows 没有 SIGTERM，Node 的 kill('SIGTERM') 在这里也是直接 TerminateProcess。
func terminateProcess(command *exec.Cmd) error { return killProcess(command) }

// killProcess 结束子进程本身；它再拉起的进程收不到（与 Node 相同）。
func killProcess(command *exec.Cmd) error {
	if command.Process == nil {
		return os.ErrProcessDone
	}
	return command.Process.Kill()
}

// isBrokenPipe：写的管道读端已经没人了。
func isBrokenPipe(err error) bool {
	return errors.Is(err, syscall.ERROR_BROKEN_PIPE) || errors.Is(err, errorNoData)
}

func hasPathSeparator(file string) bool { return strings.ContainsAny(file, `:\/`) }

// executableExts 同 exec.LookPath 读 PATHEXT：转小写、补上点；一个都没有就用默认的四个。
func executableExts(pathext string) []string {
	var exts []string
	for _, ext := range strings.Split(strings.ToLower(pathext), ";") {
		if ext == "" {
			continue
		}
		if ext[0] != '.' {
			ext = "." + ext
		}
		exts = append(exts, ext)
	}
	if len(exts) == 0 {
		return []string{".com", ".exe", ".bat", ".cmd"}
	}
	return exts
}

// checkExecutable 同 exec.LookPath：存在且不是目录。
func checkExecutable(file string) error {
	info, err := os.Stat(file)
	if err != nil {
		return err
	}
	if info.IsDir() {
		return fs.ErrPermission
	}
	return nil
}
