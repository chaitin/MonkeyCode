// [INPUT]: 依赖执行设备的 shell、环境和会话目录。
// [OUTPUT]: 构造内部 PTY 配置，过滤宿主变量并固定终端类型。
// [POS]: 启动策略；客户端请求不能提交命令、目录或环境覆盖。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package terminal

import (
	"errors"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/terminal/pty"
)

func defaultConfig(session Session, size pty.Size) (pty.Config, error) {
	shell := os.Getenv("SHELL")
	args := []string{"-l"}
	if runtime.GOOS == "windows" {
		shell = os.Getenv("COMSPEC")
		args = nil
		if shell == "" {
			shell = filepath.Join(os.Getenv("SystemRoot"), "System32", "cmd.exe")
		}
	} else {
		shell = chooseShell(shell, pty.OhosShell())
	}
	path, err := resolveShell(shell)
	if err != nil {
		return pty.Config{}, err
	}
	env := make([]string, 0, len(os.Environ())+2)
	for _, value := range os.Environ() {
		name, _, _ := strings.Cut(value, "=")
		name = strings.ToUpper(name)
		if strings.HasPrefix(name, "MONKEYAI_") {
			continue
		}
		switch name {
		case "ELECTRON_RUN_AS_NODE", "NODE_CHANNEL_FD", "NODE_CHANNEL_SERIALIZATION_MODE", "TERM", "COLORTERM":
			continue
		}
		env = append(env, value)
	}
	env = append(env, "TERM=xterm-256color", "COLORTERM=truecolor")
	return pty.Config{Shell: path, Args: args, Cwd: session.Cwd, Env: env, Size: size}, nil
}

// chooseShell 决定非 Windows 平台的解释器。鸿蒙优先：它的 SHELL 可能指向 /bin/sh，
// 那是 /system/bin 的软链，沙箱 stat 不了；真实路径固定可用，也不依赖 PATH。
func chooseShell(inherited, defaultOhosShell string) string {
	if defaultOhosShell != "" {
		return defaultOhosShell
	}
	if inherited == "" {
		return "/bin/sh"
	}
	return inherited
}

// resolveShell 定位解释器。鸿蒙沙箱对系统分区只放行 access 与 exec，stat 一律 EACCES
// （实测 /bin/sh 可执行但不可 stat），而 exec.LookPath 对绝对路径正是先 stat。
// 权限错误不能当作不可用：把绝对路径直接交给 exec，由启动时的 execve 决定成败。
func resolveShell(shell string) (string, error) {
	path, err := exec.LookPath(shell)
	if err == nil || runtime.GOOS == "windows" || !filepath.IsAbs(shell) {
		return path, err
	}
	if errors.Is(err, fs.ErrPermission) {
		return shell, nil
	}
	return "", err
}
