// [INPUT]: 依赖单文件资源、Linux 部署编排及 CLI 信号上下文。
// [OUTPUT]: 提供安装、卸载及维护反馈；拒绝显式空运行账号，按调用者提示维护命令，手动安装显示前台命令。
// [POS]: 面向安装用户的可读反馈；JSON 模式保留真实阶段，不泄露执行凭据。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"

	"github.com/chaitin/MonkeyAI/runtime/internal/bundledengine"
	"github.com/chaitin/MonkeyAI/runtime/internal/deployment"
	"github.com/chaitin/MonkeyAI/runtime/internal/distribution"
)

func setupRuntime(args []string, uninstall bool) int {
	name := "setup"
	if uninstall {
		name = "uninstall"
	}
	flags := flag.NewFlagSet(name, flag.ContinueOnError)
	jsonOutput := flags.Bool("json", false, "print structured installation progress")
	server := flags.String("server", "", "control plane URL")
	serverID := flags.String("server-id", "", "expected control plane identity")
	userID := flags.String("user", "", "expected account ID")
	runAs := flags.String("run-as", "", "existing Linux user to run tasks; first install defaults to the sudo caller or root on direct root login")
	deviceName := flags.String("name", "", "device display name")
	installOnly := flags.Bool("install-only", false, "install a fresh service without authorization or machine identity")
	reauthorize := flags.Bool("reauthorize", false, "authorize again after explicitly stopping the service")
	purge := flags.Bool("purge", false, "remove installation-owned state and configuration; requires --yes")
	yes := flags.Bool("yes", false, "confirm the data removal requested by --purge")
	if err := flags.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}
	if flags.NArg() != 0 || uninstall && specified(flags, "server", "server-id", "user", "run-as", "name", "install-only", "reauthorize") || !uninstall && specified(flags, "purge", "yes") || *installOnly && specified(flags, "server", "server-id", "user", "name", "reauthorize") || !uninstall && !*installOnly && *server == "" {
		flags.Usage()
		return 2
	}
	if *runAs == "" && specified(flags, "run-as") {
		fmt.Fprintln(os.Stderr, "--run-as 需要指定已有 Linux 用户名。")
		return 2
	}
	if *purge && !*yes {
		fmt.Fprintln(os.Stderr, "--purge 会删除本安装的配置、授权、会话和状态目录内的工作区。确认后加 --yes；用户主目录和外部工作区保留。")
		return 2
	}
	output := installationOutput(*jsonOutput)
	bundle, err := bundledengine.Current()
	if err != nil {
		return installationFailure(err, *jsonOutput)
	}
	executable, err := os.Executable()
	if err != nil {
		return installationFailure(err, *jsonOutput)
	}
	manager := deployment.New(bundle, executable, output)
	ctx, cancel := runtimeContext()
	defer cancel()
	if uninstall {
		err = manager.Uninstall(ctx, *purge)
	} else {
		err = manager.Setup(ctx, deployment.Options{Target: deployment.Target{Server: *server, ServerID: *serverID, UserID: *userID}, Name: *deviceName, RunAs: *runAs, InstallOnly: *installOnly, Reauthorize: *reauthorize})
	}
	if err != nil {
		if uninstall && !*jsonOutput && errors.Is(err, deployment.ErrBusy) {
			fmt.Fprintln(os.Stderr, "卸载未完成：安装仍被占用。手动运行的实例请先按 Ctrl+C 或通过其监督器停止；其他维护操作请等待完成后重试。")
			return deployment.ErrorCode(err)
		}
		return installationFailure(err, *jsonOutput)
	}
	return 0
}

func bundleInformation(notices bool) int {
	bundle, err := bundledengine.Current()
	if err != nil {
		return standaloneFailure(err)
	}
	if notices {
		fmt.Fprint(os.Stdout, bundle.Licenses())
	} else {
		_ = json.NewEncoder(os.Stdout).Encode(bundle.Info)
	}
	return 0
}

func installedRuntimeStatus() int {
	executable, err := os.Executable()
	if err != nil {
		return standaloneFailure(err)
	}
	ctx, cancel := runtimeContext()
	defer cancel()
	status, err := deployment.New(nil, executable, nil).InstalledStatus(ctx)
	if err != nil {
		emit("error", map[string]any{"reason": err.Error()})
		return 1
	}
	data, _ := json.Marshal(status)
	var fields map[string]any
	_ = json.Unmarshal(data, &fields)
	emit("status", fields)
	return 0
}

func installationOutput(jsonOutput bool) deployment.Emit {
	return func(event deployment.Event) {
		if jsonOutput {
			_ = json.NewEncoder(os.Stdout).Encode(event)
			return
		}
		switch event["event"] {
		case "checking_update":
			fmt.Fprintln(os.Stdout, "正在检查更新…")
		case "downloading_update":
			fmt.Fprintf(os.Stdout, "正在下载并校验版本：%v\n", event["version"])
		case "preparing_upgrade":
			fmt.Fprintf(os.Stdout, "正在准备版本：%v；完成校验后再切换服务。\n", event["version"])
		case "stopping_for_upgrade":
			fmt.Fprintln(os.Stdout, "正在重启执行服务以完成升级；运行中的任务和终端会中断，会话和工作区保留。")
		case "stopping_for_uninstall":
			fmt.Fprintln(os.Stdout, "正在停止执行服务并卸载；运行中的任务和终端会中断。")
		case "up_to_date":
			fmt.Fprintf(os.Stdout, "当前已安装此版本：%v，无需重启。\n", event["version"])
			if event["serviceMode"] == "manual" {
				printForegroundCommand(event)
			}
		case "upgraded":
			if event["serviceMode"] == "manual" {
				fmt.Fprintf(os.Stdout, "已更新到 %v，当前尚未启动。\n", event["version"])
				printForegroundCommand(event)
			} else if event["running"] == true {
				fmt.Fprintf(os.Stdout, "已更新到 %v，执行服务已恢复运行。\n", event["version"])
			} else {
				fmt.Fprintf(os.Stdout, "已更新到 %v；升级前服务已停止，继续保持停止。\n", event["version"])
			}
		case "installed":
			fmt.Fprintf(os.Stdout, "程序已安装：%v\n运行用户：%v；主目录：%v\n", event["version"], event["runAs"], event["home"])
		case "authorize":
			fmt.Fprintf(os.Stdout, "请在浏览器打开：%v\n输入设备码：%v\n等待确认设备授权…\n", event["verificationUri"], event["userCode"])
		case "authorized":
			fmt.Fprintln(os.Stdout, "设备授权已保存。")
		case "connecting":
			fmt.Fprintln(os.Stdout, "系统服务已启动，正在连接服务端…")
		case "pending":
			fmt.Fprintln(os.Stdout, "程序已安装，连接尚未完成。服务会继续重连；用 systemctl status monkeyai-runtime 和 journalctl -u monkeyai-runtime 检查状态。")
		case "done":
			if event["serviceMode"] == "manual" {
				if event["authorized"] == true {
					fmt.Fprintln(os.Stdout, "程序已安装，设备授权已保存；当前尚未启动。")
				} else {
					fmt.Fprintln(os.Stdout, "离线预装完成，尚未授权。请先重新执行 setup 完成设备授权，再启动。")
				}
				if machineID, ok := event["machineId"].(string); ok && machineID != "" {
					fmt.Fprintf(os.Stdout, "设备 ID：%s\n", machineID)
				}
				printForegroundCommand(event)
			} else if event["online"] == true {
				fmt.Fprintf(os.Stdout, "设备已上线，可在 Desktop 的设备列表中打开。\n设备 ID：%v\n", event["machineId"])
			} else {
				fmt.Fprintln(os.Stdout, "离线预装完成。服务尚未启用，尚未生成设备身份或授权。")
			}
		case "uninstalled":
			if event["dataPreserved"] == true {
				fmt.Fprintln(os.Stdout, "服务已卸载，身份与会话数据已保留。重新安装后可重新授权使用。")
			} else {
				fmt.Fprintln(os.Stdout, "服务、安装配置和本地数据已删除。重新安装将创建新设备。")
			}
			fmt.Fprintln(os.Stdout, "已尝试撤销远端授权；请在设备列表核对。")
		}
	}
}

func printForegroundCommand(event deployment.Event) {
	if command, ok := event["startCommand"].(string); ok && command != "" {
		fmt.Fprintf(os.Stdout, "前台启动命令：\n%s\n", command)
	}
	fmt.Fprintln(os.Stdout, "此命令占用当前终端，不会配置后台常驻或开机启动；按 Ctrl+C 停止。")
}

func installationFailure(err error, jsonOutput bool) int {
	var conflict *deployment.ConflictError
	hasConflict := errors.As(err, &conflict)
	if jsonOutput {
		event := deployment.Event{"event": "error", "reason": err.Error()}
		if hasConflict {
			event["reason"], event["path"], event["details"] = deployment.ErrConflict.Error(), conflict.Path, conflict.Detail
		}
		_ = json.NewEncoder(os.Stdout).Encode(event)
	} else if hasConflict {
		fmt.Fprintf(os.Stderr, "安装校验未通过：%s\n文件：%s\n", conflict.Detail, conflict.Path)
	} else if errors.Is(err, deployment.ErrBusy) {
		fmt.Fprintf(os.Stderr, "安装未继续：服务或安装事务仍在运行。手动实例请先按 Ctrl+C 或通过其监督器停止；系统服务请执行 %s。更新程序请使用 upgrade。\n", deployment.AdminCommand("systemctl stop monkeyai-runtime"))
	} else if errors.Is(err, deployment.ErrDowngrade) {
		fmt.Fprintln(os.Stderr, "安装未继续：当前安装器不支持降级，已有身份和会话数据已保留。请使用相同或更新版本。")
	} else if errors.Is(err, distribution.ErrNotConfigured) || errors.Is(err, distribution.ErrNotPublished) {
		fmt.Fprintf(os.Stderr, "自动更新频道尚未配置或发布，现有服务未停止。取得新版安装文件后，执行 %s 即可升级。\n", deployment.AdminCommand("./monkeyai-runtime upgrade"))
	} else if err.Error() == "installation_run_user_required" {
		fmt.Fprintln(os.Stderr, "无法确定运行账号。请在 setup 后添加 --run-as <已有 Linux 用户名>；若要以 root 运行任务，请指定 --run-as root。")
	} else if err.Error() == "service_shell_unsupported" {
		fmt.Fprintln(os.Stderr, "安装未继续：独立 BSD csh 无法按此方式加载登录环境。请为选定账号使用 tcsh、bash 或 zsh 登录 shell 后重试；不会自动更换运行用户。")
	} else if err.Error() == "runtime_service_managed" {
		fmt.Fprintf(os.Stderr, "此安装由 systemd 托管。请执行 %s 启动服务。\n", deployment.AdminCommand("systemctl start monkeyai-runtime"))
	} else if err.Error() == "runtime_upgrade_incomplete" {
		fmt.Fprintf(os.Stderr, "安装版本切换尚未完成。请先执行 %s 完成升级，再运行 run。\n", deployment.AdminCommand("monkeyai-runtime upgrade"))
	} else {
		fmt.Fprintf(os.Stderr, "操作未完成：%v\n", err)
	}
	return deployment.ErrorCode(err)
}
