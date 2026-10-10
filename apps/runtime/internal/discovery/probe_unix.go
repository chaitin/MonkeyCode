//go:build !windows

/**
 * [INPUT]: 依赖 Unix 进程组、信号与执行权限。
 * [OUTPUT]: 提供 Unix 子进程控制和可执行文件判定。
 * [POS]: MCP 探测的平台边界；关闭整个进程组。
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

// 探测子进程在 Unix 上的做法：自成进程组，结束时信号发给整个组。

// envNamesFoldCase：Unix 的环境变量名区分大小写。测试会临时改成 true 来走 Windows 的规则。
var envNamesFoldCase = false

// configureProcess 让子进程自成一个进程组（组号就是它的 pid）：npx/uvx/sh 这类包装拉起的真正服务器是孙进程，
// 结束时要连它们一起结束，否则孙进程一直占着管道。
func configureProcess(command *exec.Cmd) {
	command.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
}

// terminateProcess 请整个进程组退出（SDK 关闭时的 SIGTERM）。
func terminateProcess(command *exec.Cmd) error { return signalGroup(command, syscall.SIGTERM) }

// killProcess 强制结束整个进程组。
func killProcess(command *exec.Cmd) error { return signalGroup(command, syscall.SIGKILL) }

func signalGroup(command *exec.Cmd, signal syscall.Signal) error {
	// pid 不可能 <= 0；真出现了也不能发：-0 是自己的进程组，-(-1) 是 init
	if command.Process == nil || command.Process.Pid <= 0 {
		return os.ErrProcessDone
	}
	if err := syscall.Kill(-command.Process.Pid, signal); err != nil {
		if errors.Is(err, syscall.ESRCH) {
			return os.ErrProcessDone
		}
		return err
	}
	return nil
}

// isBrokenPipe：写的管道读端已经没人了。
func isBrokenPipe(err error) bool { return errors.Is(err, syscall.EPIPE) }

func hasPathSeparator(file string) bool { return strings.Contains(file, "/") }

// executableExts：Unix 不按扩展名找命令。
func executableExts(string) []string { return nil }

// checkExecutable 同 exec.LookPath：普通文件，且有执行位。
func checkExecutable(file string) error {
	info, err := os.Stat(file)
	if err != nil {
		return err
	}
	if info.IsDir() {
		return syscall.EISDIR
	}
	if info.Mode()&0o111 == 0 {
		return fs.ErrPermission
	}
	return nil
}
