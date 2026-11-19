//go:build linux

// [INPUT]: 依赖运行账号查询、systemctl、登录 shell、UID/GID 和现有 CLI 事件。
// [OUTPUT]: 允许 Linux amd64/arm64 安装，探测 systemd；以记录账号加载登录环境并执行命令，并提供服务启停。
// [POS]: 系统安装的 Linux 适配，不代替 runtime 的身份与业务协议。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package deployment

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"runtime"
	"sort"
	"strings"
	"syscall"
	"time"
)

type linuxSystem struct{}

func newSystem(Paths) System { return &linuxSystem{} }

func (*linuxSystem) Check(ctx context.Context) error {
	if os.Geteuid() != 0 {
		return errors.New("installation_requires_root")
	}
	if runtime.GOARCH != "amd64" && runtime.GOARCH != "arm64" {
		return errors.New("unsupported_installation_arch")
	}
	for _, name := range []string{"/usr/bin/getent", "/usr/bin/id"} {
		if _, err := os.Stat(name); err != nil {
			return errors.New("installation_tools_missing")
		}
	}
	return ctx.Err()
}

func (*linuxSystem) ServiceAvailable(ctx context.Context) (bool, error) {
	if err := ctx.Err(); err != nil {
		return false, err
	}
	info, err := os.Stat("/run/systemd/system")
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if !info.IsDir() {
		return false, errors.New("systemd_unavailable")
	}
	info, err = os.Stat("/usr/bin/systemctl")
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0111 == 0 {
		return false, errors.New("installation_tools_missing")
	}
	return true, nil
}

func (*linuxSystem) Service(ctx context.Context, action string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	args := []string{action, ServiceName + ".service"}
	if action == "state" || action == "pid" {
		property := "ActiveState"
		if action == "pid" {
			property = "MainPID"
		}
		args = []string{"show", "--property=" + property, "--value", ServiceName + ".service"}
	}
	if action == "daemon-reload" {
		args = []string{action}
	}
	switch action {
	case "state", "pid", "daemon-reload", "enable", "disable", "start", "stop":
	default:
		return "", errors.New("invalid_service_action")
	}
	cmd := exec.CommandContext(ctx, "/usr/bin/systemctl", args...)
	cmd.Env = []string{"PATH=/usr/sbin:/usr/bin:/sbin:/bin", "SYSTEMD_PAGER=cat"}
	output, err := cmd.Output()
	if err != nil {
		return "", errors.New("systemd_" + action + "_failed")
	}
	return strings.TrimSpace(string(output)), nil
}

func (*linuxSystem) Run(ctx context.Context, account Account, binary string, args []string, environment map[string]string, emit Emit) (json.RawMessage, error) {
	// Pdeathsig 绑定创建子进程的线程；授权期间固定线程，避免 Go 回收线程时误杀子进程。
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	// status 只读本机快照，不反复执行用户 profile；授权与撤销和服务启动共用登录环境。
	login := len(args) > 0 && (args[0] == "login" || args[0] == "logout")
	cmd, err := accountCommand(ctx, account, binary, args, environment, login, login)
	if err != nil {
		return nil, err
	}
	cmd.Stderr = io.Discard
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, errors.New("runtime_command_start_failed")
	}
	scanner := bufio.NewScanner(stdout)
	scanner.Buffer(make([]byte, 4096), 65536)
	var last json.RawMessage
	reason := "runtime_command_failed"
	invalidEvent := false
	started, preludeBytes := !login, 0
	for scanner.Scan() {
		// profile 的欢迎文本不属于 CLI 事件。只在固定标记之后解析，且限制前导输出。
		if !started {
			preludeBytes += len(scanner.Bytes()) + 1
			if preludeBytes > 65536 {
				invalidEvent = true
				reason = "invalid_runtime_event"
				cancel()
				break
			}
			started = scanner.Text() == commandEventMarker
			continue
		}
		var event Event
		if json.Unmarshal(scanner.Bytes(), &event) != nil {
			reason = "invalid_runtime_event"
			invalidEvent = true
			cancel()
			break
		}
		name, _ := event["event"].(string)
		if name == "status" || name == "done" {
			last = append(last[:0], scanner.Bytes()...)
		}
		if name == "error" {
			if value, ok := event["reason"].(string); ok && len(value) < 128 {
				reason = value
			}
		}
		if emit != nil {
			emit(event)
		}
	}
	if err := scanner.Err(); err != nil {
		cancel()
		reason = "invalid_runtime_event"
		invalidEvent = true
	}
	if err := cmd.Wait(); err != nil {
		if reason == ErrBusy.Error() || reason == "profile_locked" || reason == "runtime_running" {
			return nil, ErrBusy
		}
		return nil, errors.New(reason)
	}
	if invalidEvent {
		return nil, errors.New("invalid_runtime_event")
	}
	if len(last) == 0 {
		return nil, errors.New(reason)
	}
	return last, nil
}

// Foreground 直接交接终端；与授权命令共用运行身份和登录环境，不解析 runtime 输出。
func (*linuxSystem) Foreground(ctx context.Context, account Account, binary string, args []string, environment map[string]string) error {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	cmd, err := accountCommand(ctx, account, binary, args, environment, true, false)
	if err != nil {
		return err
	}
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	err = cmd.Run()
	if errors.Is(err, context.Canceled) && cmd.ProcessState != nil && cmd.ProcessState.Success() {
		return nil
	}
	return err
}

// 调用方持有 OS 线程直至进程退出，确保 Pdeathsig 不被 Go 线程回收误触发。
func accountCommand(ctx context.Context, account Account, binary string, args []string, environment map[string]string, login, withMarker bool) (*exec.Cmd, error) {
	groups, err := accountGroups(ctx, account.Name)
	if err != nil {
		return nil, err
	}
	cmd := exec.CommandContext(ctx, binary, args...)
	if login {
		argv := loginShellArgs(account.Shell, binary, args, withMarker)
		cmd = exec.CommandContext(ctx, account.Shell, argv[1:]...)
		cmd.Args[0] = argv[0]
	}
	cmd.Dir = account.Home
	cmd.Env = make([]string, 0, len(environment))
	for key, value := range environment {
		cmd.Env = append(cmd.Env, key+"="+value)
	}
	sort.Strings(cmd.Env)
	cmd.SysProcAttr = &syscall.SysProcAttr{Credential: &syscall.Credential{Uid: uint32(account.UID), Gid: uint32(account.GID), Groups: groups}, Pdeathsig: syscall.SIGTERM}
	cmd.Cancel = func() error { return cmd.Process.Signal(syscall.SIGTERM) }
	cmd.WaitDelay = 35 * time.Second
	return cmd, nil
}
