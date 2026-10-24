// [INPUT]: 依赖安装记录、部署层前台启动及 CLI 信号上下文。
// [OUTPUT]: 提供 run 命令；沿安装账号启动前台 runtime，不接受身份或路径覆盖。
// [POS]: 无系统服务时的安装版启动入口；业务执行与输出仍由 serve 提供。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/exec"

	"github.com/chaitin/MonkeyAI/runtime/internal/deployment"
)

func runInstalledRuntime(args []string) int {
	flags := flag.NewFlagSet("run", flag.ContinueOnError)
	if err := flags.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}
	if flags.NArg() != 0 {
		flags.Usage()
		return 2
	}
	executable, err := os.Executable()
	if err != nil {
		return installationFailure(err, false)
	}
	ctx, cancel := runtimeContext()
	defer cancel()
	if err := deployment.New(nil, executable, nil).RunForeground(ctx); err != nil {
		if errors.Is(err, context.Canceled) {
			return 0
		}
		if errors.Is(err, deployment.ErrBusy) {
			fmt.Fprintln(os.Stderr, "前台启动未继续：此安装仍有运行进程或维护操作，请先停止已有实例或等待维护完成。")
			return deployment.ErrorCode(err)
		}
		var exited *exec.ExitError
		if errors.As(err, &exited) && exited.ExitCode() > 0 {
			return exited.ExitCode()
		}
		return installationFailure(err, false)
	}
	return 0
}
