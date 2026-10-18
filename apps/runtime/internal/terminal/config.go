// [INPUT]: 依赖执行设备的 shell、环境和会话目录。
// [OUTPUT]: 构造内部 PTY 配置，过滤宿主变量并固定终端类型。
// [POS]: 启动策略；客户端请求不能提交命令、目录或环境覆盖。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package terminal

import (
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
	} else if shell == "" {
		shell = "/bin/sh"
	}
	path, err := exec.LookPath(shell)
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
