// [INPUT]: 依赖当前内嵌资源、安装记录、签名更新频道及 Linux 部署事务。
// [OUTPUT]: 提供 upgrade，区分已安装入口查版和新版安装包升级；缺少管理员权限时提示对应的 sudo 用法。
// [POS]: 更新入口；不要求重复输入 server，不取得新授权，下载验证完成后才运行新安装器。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/bundledengine"
	"github.com/chaitin/MonkeyAI/runtime/internal/deployment"
	"github.com/chaitin/MonkeyAI/runtime/internal/distribution"
)

func upgradeRuntime(args []string) int {
	flags := flag.NewFlagSet("upgrade", flag.ContinueOnError)
	jsonOutput := flags.Bool("json", false, "print structured upgrade progress")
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
	failure := func(err error) int {
		if !*jsonOutput && errors.Is(err, deployment.ErrRequiresRoot) {
			fmt.Fprintln(os.Stderr, "升级需要管理员权限。使用已安装的 runtime 时，请执行：\nsudo monkeyai-runtime upgrade\n如果刚才运行的是下载的安装包，请在原命令前加 sudo，保留安装包路径。")
			return deployment.ErrorCode(err)
		}
		if !*jsonOutput && errors.Is(err, deployment.ErrBusy) {
			fmt.Fprintln(os.Stderr, "升级未开始：安装仍被占用。手动运行的实例请先按 Ctrl+C 或通过其监督器停止；其他维护操作请等待完成后重试。")
			return deployment.ErrorCode(err)
		}
		return installationFailure(err, *jsonOutput)
	}
	bundle, err := bundledengine.Current()
	if err != nil {
		return failure(err)
	}
	executable, err := os.Executable()
	if err != nil {
		return failure(err)
	}
	output := installationOutput(*jsonOutput)
	m := deployment.New(bundle, executable, output)
	ctx, cancel := runtimeContext()
	defer cancel()
	record, err := m.Installed(ctx)
	if err != nil {
		return failure(err)
	}
	// 新文件是显式选择的升级包；安装目录内的入口负责频道检查和中断恢复。
	insideInstallation, err := filepath.Rel(m.Paths.Program, executable)
	if err != nil {
		return failure(err)
	}
	localPackage := insideInstallation == ".." || strings.HasPrefix(insideInstallation, ".."+string(os.PathSeparator))
	if localPackage {
		if err := m.Upgrade(ctx); err != nil {
			return failure(err)
		}
		return 0
	}
	installed, err := m.InstalledExecutable(record)
	if err != nil {
		return failure(err)
	}
	if record.Pending != nil {
		if filepath.Clean(installed) != filepath.Clean(executable) {
			return runUpgradeInstaller(ctx, installed, *jsonOutput)
		}
	}
	if record.Pending != nil || record.RestartAfterUpgrade {
		if err := m.Upgrade(ctx); err != nil {
			return failure(err)
		}
		return 0
	}
	if filepath.Clean(installed) != filepath.Clean(executable) {
		return failure(deployment.ErrConflict)
	}
	output(deployment.Event{"event": "checking_update"})
	if bundle.Info.Updates == nil {
		return failure(distribution.ErrNotConfigured)
	}
	candidate, err := bundle.Info.Updates.Latest(ctx)
	if err != nil {
		return failure(err)
	}
	if deployment.OlderVersion(candidate.Version, record.Active.Version) {
		return failure(deployment.ErrDowngrade)
	}
	if candidate.Version == record.Active.Version && candidate.SHA256 == record.Active.SHA256 && candidate.Size == record.Active.Size {
		event := deployment.Event{"event": "up_to_date", "version": candidate.Version}
		if record.ServiceMode == deployment.ServiceManual {
			event["serviceMode"], event["startCommand"] = record.ServiceMode, m.StartCommand()
		}
		output(event)
		return 0
	}
	directory, err := m.TemporaryUpdateDirectory()
	if err != nil {
		return failure(err)
	}
	defer os.RemoveAll(directory)
	output(deployment.Event{"event": "downloading_update", "version": candidate.Version})
	path, err := candidate.Download(ctx, directory)
	if err != nil {
		return failure(err)
	}
	if err := verifyUpgradeProgram(ctx, path, candidate); err != nil {
		return failure(err)
	}
	return runUpgradeInstaller(ctx, path, *jsonOutput)
}

// 仅对已验签且落入管理员私有目录的文件执行；元数据也必须与签名版本对应。
func verifyUpgradeProgram(ctx context.Context, path string, candidate distribution.Candidate) error {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	command := exec.CommandContext(ctx, path, "bundle-info")
	command.WaitDelay = time.Second
	output, err := command.StdoutPipe()
	if err != nil {
		return err
	}
	if err := command.Start(); err != nil {
		return distribution.ErrInvalid
	}
	data, readErr := io.ReadAll(io.LimitReader(output, 64*1024+1))
	if readErr != nil || len(data) > 64*1024 {
		_ = command.Process.Kill()
	}
	err = command.Wait()
	var info bundledengine.Info
	if err != nil || readErr != nil || len(data) > 64*1024 || json.Unmarshal(data, &info) != nil || info.Version != candidate.Version || info.OS != "linux" || info.Arch != runtime.GOARCH || info.RuntimeRevision != candidate.RuntimeRevision || info.EngineRevision != candidate.EngineRevision {
		return distribution.ErrInvalid
	}
	return nil
}

func runUpgradeInstaller(ctx context.Context, path string, jsonOutput bool) int {
	args := []string{"upgrade"}
	if jsonOutput {
		args = append(args, "--json")
	}
	command := exec.CommandContext(ctx, path, args...)
	command.Stdin, command.Stdout, command.Stderr = os.Stdin, os.Stdout, os.Stderr
	command.Cancel = func() error { return command.Process.Signal(syscall.SIGTERM) }
	command.WaitDelay = 35 * time.Second
	if err := command.Run(); err != nil {
		var exited *exec.ExitError
		if errors.As(err, &exited) && exited.ExitCode() > 0 {
			return exited.ExitCode()
		}
		return installationFailure(errors.New("runtime_upgrade_command_failed"), jsonOutput)
	}
	return 0
}
