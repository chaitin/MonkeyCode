/**
 * [INPUT]: 依赖宿主握手、身份子命令、支持分段计时的服务器 TLS 策略与 App。
 * [OUTPUT]: 分派 Windows 浏览器选择器与 macOS 登录浏览器查询和打开命令，提供托管、独立运行、Linux 安装、前台启动和主动升级命令；独立状态根不读取宿主 init。
 * [POS]: 命令分派与旧宿主协议边界；HTTP 生命周期由 serve.go 复用。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// monkeyai-runtime 是 MonkeyAI 的 Go 内核（docs/RUNTIME-ARCHITECTURE.md）。子命令：
//
//	serve  --profile-dir <dir> --engine-bin <path> [--permission-mode auto]
//	       stdin 第一行收 init（serverUrl、userId、deviceName、dataKey、token、clientVersion、platform、webOrigin，
//	       可选 credentials 交接），起本机 HTTP 面，stdout 报 {"event":"ready","version","port"}；init 带了 credentials 时 ready 另有
//	       "credentials":"saved"|"unsaved"，表示它有没有写进凭据文件（宿主只在 saved 时删自己的旧副本）。stdin 关闭或 SIGTERM 即收尾。
//	       同一 profile 同时只有一个 serve：profile 里的 runtime.lock 由操作系统持有（进程没了就释放），
//	       被占用时 stdout 报 {"event":"error","reason":"profile_locked","pid"} 并以 1 退出
//	login  --server <url> [--profile-dir <dir>] [--no-browser] [--desktop-return <url>] [--lang <locale>] [--user <id>]
//	       stdin 第一行收 {"type":"init","dataKey"?}；stdout 先报 {"event":"authorize","url"}。
//	       给了 --profile-dir（旧直接 CLI，init 里必须有 dataKey）就直接落盘，之后不看 stdin，取消靠信号；
//	       没给（desktop 托管：登录的是谁决定 profile）则宿主要一直拿着 stdin（关闭即取消），拿到用户后报
//	       {"event":"user","user"}，等 stdin 的 {"type":"save","profileDir","dataKey"} 再落盘。
//	       完成后报 {"event":"done","user"}，失败报 {"event":"error","reason"}，reason 只有错误码
//	       --desktop-return 由已注册系统协议的桌面宿主传入，回调页提示打开 MonkeyAI
//	logout --profile-dir <dir> [--server <url>]
//	       stdin 第一行收 {"type":"init","dataKey"}；撤销网关密钥与 token、删凭据文件，stdout 报 done。
//	       这个 profile 还有 serve 在跑（runtime.lock 被占）就不替它收尾：报 {"event":"error","reason":"runtime_running","pid"} 以 1 退出
//	choose-login-browser：Windows 从 stdin 读取授权 URI 并显示系统选择器。macOS 的 list/open 从 stdin 读取 JSON，查询或打开候选应用。
//	certificates：导出内置 CA 公共证书
//	verify-certificate：stdin 接收 {hostname,certificates}，离线校验服务器证书链
//	version
//
// 独立安装入口（不读取 stdin）：login --device-code --state-dir <dir> --server <url>，
// serve --state-dir <dir> --engine-bin <path>，status/logout --state-dir <dir>。
// 系统安装的 run 从安装记录读取运行账号和状态目录，不接受身份或路径覆盖。
// 安装身份与受限密钥文件由 installation 保管；不支持直接导入 Desktop 数据。
//
// --profile-dir 缺省取 MONKEYAI_PROFILE_DIR，--engine-bin 缺省取 MONKEYAI_OHMYAGENT_BIN。
// 退出码：0 成功，1 失败，2 参数、init 或 save 行不对。秘密不走命令行、普通环境变量或日志；日志只写 stderr。
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/app"
	"github.com/chaitin/MonkeyAI/runtime/internal/host"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/netdns"
	"github.com/chaitin/MonkeyAI/runtime/internal/profilelock"
	"github.com/chaitin/MonkeyAI/runtime/internal/serverhttp"
)

// 宿主等 10 秒后强杀并在同一 profile 上拉起新进程；必须更早自行退出，避免两个运行时并存
const shutdownDeadline = 9 * time.Second

func logf(format string, args ...any) {
	fmt.Fprintf(os.Stderr, "[runtime] "+format+"\n", args...)
}

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "usage: monkeyai-runtime serve|run|login|logout|status|setup|upgrade|uninstall|bundle-info|licenses|certificates|verify-certificate|version [flags]")
		os.Exit(2)
	}
	// 鸿蒙上系统 /etc/resolv.conf 是只读旧文件，纯 Go 解析器只认它；宿主读出系统真正在用的
	// DNS 服务器后经环境变量交过来。没有该变量时是空操作，其它平台行为不变。
	// 不恢复：每个子命令都是一次性进程，退出时内核回收；恢复函数留给测试。
	netdns.Install()
	switch os.Args[1] {
	case "serve":
		os.Exit(serve(os.Args[2:]))
	case "run":
		os.Exit(runInstalledRuntime(os.Args[2:]))
	case "login":
		os.Exit(login(os.Args[2:]))
	case "choose-login-browser":
		os.Exit(chooseLoginBrowser())
	case "logout":
		os.Exit(logout(os.Args[2:]))
	case "status":
		os.Exit(standaloneStatus(os.Args[2:]))
	case "setup":
		os.Exit(setupRuntime(os.Args[2:], false))
	case "upgrade":
		os.Exit(upgradeRuntime(os.Args[2:]))
	case "uninstall":
		os.Exit(setupRuntime(os.Args[2:], true))
	case "bundle-info":
		os.Exit(bundleInformation(false))
	case "licenses":
		os.Exit(bundleInformation(true))
	case "certificates":
		fmt.Print(serverhttp.Certificates())
	case "verify-certificate":
		os.Exit(verifyCertificate())
	case "version", "--version":
		fmt.Println(app.Version)
	default:
		fmt.Fprintf(os.Stderr, "unknown command %q\n", os.Args[1])
		os.Exit(2)
	}
}

// emit 在 stdout 上打一行事件；只有地址、用户与错误码，没有秘密。
func emit(event string, fields map[string]any) {
	line := map[string]any{"event": event}
	for key, value := range fields {
		line[key] = value
	}
	var buffer bytes.Buffer
	encoder := json.NewEncoder(&buffer)
	// 授权地址里的 & 要原样打出来，人才能照着粘贴
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(line); err != nil {
		return
	}
	_, _ = os.Stdout.Write(buffer.Bytes())
}

// failReason 把登录失败归成一个错误码；OAuth 的描述文字不进 stdout。
func failReason(err error) string {
	var oauthErr *identity.OAuthError
	if errors.As(err, &oauthErr) && oauthErr.Code != "" {
		return oauthErr.Code
	}
	return "login_failed"
}

// readDataKey 从 stdin 的 init 行拿数据密钥。
func readDataKey() ([]byte, error) {
	boot, err := host.ReadKeyInit(os.Stdin)
	if err != nil {
		return nil, err
	}
	return boot.DataKeyBytes()
}

func login(args []string) int {
	started := time.Now()
	flags := flag.NewFlagSet("login", flag.ContinueOnError)
	server := flags.String("server", "", "control plane URL")
	profileDir := flags.String("profile-dir", os.Getenv("MONKEYAI_PROFILE_DIR"), "profile directory; leave it empty to let the host choose one after the user is known")
	noBrowser := flags.Bool("no-browser", false, "do not open the system browser; the host or the user opens the authorize URL from stdout")
	desktopReturn := flags.String("desktop-return", "", "desktop return URL: fixed modern or legacy application link")
	lang := flags.String("lang", "zh-CN", "desktop display language for the browser landing page")
	expectUser := flags.String("user", "", "the account that must sign in (re-login); any other user fails with user_mismatch")
	expectServerID := flags.String("server-id", "", "expected standalone control plane identity")
	stateDir := flags.String("state-dir", "", "standalone installation directory")
	deviceCode := flags.Bool("device-code", false, "authorize a standalone runtime with a device code")
	deviceName := flags.String("name", "", "standalone device display name; defaults to hostname")
	if err := flags.Parse(args); err != nil {
		return 2
	}
	if *server == "" {
		logf("login needs --server")
		return 2
	}
	if *stateDir != "" || *deviceCode {
		if *stateDir == "" || !*deviceCode || specified(flags, "profile-dir", "desktop-return") || flags.NArg() != 0 {
			emit("error", map[string]any{"reason": "invalid_standalone_options"})
			return 2
		}
		return standaloneLogin(*stateDir, *server, *expectUser, *deviceName, *expectServerID)
	}
	if *expectServerID != "" {
		return 2
	}
	// init 之后 stdin 还会来 save 行，所有行都经同一个读取器
	reader := host.NewReader(os.Stdin)
	boot, err := host.ReadLoginInit(reader)
	if err != nil {
		logf("%v", err)
		emit("error", map[string]any{"reason": "invalid_init"})
		return 2
	}
	restoreHTTP, err := serverhttp.InstallWithTLSLog(*server, func(format string, args ...any) {
		logf(format+" login_elapsed_ms=%d", append(args, time.Since(started).Milliseconds())...)
	})
	if err != nil {
		logf("configure server certificates: %v", err)
		emit("error", map[string]any{"reason": "network_error"})
		return 1
	}
	defer restoreHTTP()
	// 目录定了就直接落盘（独立运行），密钥必须随 init 给；没定目录则授权后报出用户，等宿主的 save 行
	direct := *profileDir != ""
	var dataKey []byte
	if direct {
		if dataKey, err = boot.DataKeyBytes(); err != nil {
			logf("%v", err)
			emit("error", map[string]any{"reason": "missing_data_key"})
			return 2
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	signals := make(chan os.Signal, 1)
	signal.Notify(signals, syscall.SIGTERM, syscall.SIGINT)
	go func() {
		select {
		case <-signals:
			cancel()
		case <-ctx.Done():
		}
	}()
	// 托管模式下 stdin 关闭说明宿主走了，登录随之取消；宿主写完 init 行后要一直拿着 stdin 直到收到 done，
	// 之后的行只认 save 指令。旧直接 CLI（目录定了）不再看 stdin：管道关了也接着等浏览器，取消靠信号
	lines := make(chan []byte, 1)
	if !direct {
		go func() {
			defer cancel()
			for {
				line, err := host.ReadLine(reader)
				if err != nil {
					return
				}
				select {
				case lines <- line:
				default:
					logf("ignoring an unexpected stdin line")
				}
			}
		}()
	}
	fail := func(err error) int {
		reason := failReason(err)
		if ctx.Err() != nil && reason == "login_failed" {
			reason = "cancelled"
		}
		logf("login failed: %s", reason)
		emit("error", map[string]any{"reason": reason})
		return 1
	}
	session, err := identity.Authorize(ctx, identity.LoginOptions{
		ServerURL: *server,
		Authorize: func(url string) {
			emit("authorize", map[string]any{"url": url})
			logf("oauth login: authorize_sent login_elapsed_ms=%d", time.Since(started).Milliseconds())
		},
		OpenBrowser:   !*noBrowser,
		DesktopReturn: *desktopReturn,
		Lang:          *lang,
		ExpectUser:    *expectUser,
		Log:           func(line string) { logf("%s", line) },
	})
	if err != nil {
		return fail(err)
	}
	target := *profileDir
	if !direct {
		emit("user", map[string]any{"user": session.User})
		var line []byte
		select {
		case line = <-lines:
		case <-ctx.Done():
			// 取消和 save 行可能同时到；读取器总是先交出行再看到 EOF，所以再看一眼，有 save 就照样落盘
			select {
			case line = <-lines:
			default:
			}
		}
		if line == nil {
			// 宿主在落盘前取消了（关了 stdin 或发了信号）：token 不能留在服务端
			session.Discard()
			return fail(&identity.OAuthError{Code: "cancelled", Message: "cancelled before the credentials were saved"})
		}
		save, err := host.ParseSave(line)
		if err != nil {
			logf("%v", err)
			session.Discard()
			emit("error", map[string]any{"reason": "invalid_save"})
			return 2
		}
		target, dataKey = save.ProfileDir, save.DataKeyBytes()
	}
	if err := session.Save(target, dataKey); err != nil {
		session.Discard()
		return fail(err)
	}
	emit("done", map[string]any{"user": session.User})
	return 0
}

func logout(args []string) int {
	flags := flag.NewFlagSet("logout", flag.ContinueOnError)
	server := flags.String("server", "", "control plane URL (informational; the credentials file records its own)")
	profileDir := flags.String("profile-dir", os.Getenv("MONKEYAI_PROFILE_DIR"), "profile directory")
	stateDir := flags.String("state-dir", "", "standalone installation directory")
	if err := flags.Parse(args); err != nil {
		return 2
	}
	if *stateDir != "" {
		if specified(flags, "profile-dir", "server") || flags.NArg() != 0 {
			emit("error", map[string]any{"reason": "invalid_standalone_options"})
			return 2
		}
		return standaloneLogout(*stateDir)
	}
	if *profileDir == "" {
		logf("logout needs --profile-dir")
		return 2
	}
	dataKey, err := readDataKey()
	if err != nil {
		logf("%v", err)
		emit("error", map[string]any{"reason": "missing_data_key"})
		return 2
	}
	// serve 还在跑就不替它收尾：它自己会撤销（_monkeyai/auth/logout）；两个进程一个撤销、一个续期，会把对方刚换的 token 留成孤儿
	lock, err := profilelock.Acquire(*profileDir)
	if err != nil {
		var locked *profilelock.LockedError
		if errors.As(err, &locked) {
			emit("error", map[string]any{"reason": "runtime_running", "pid": locked.PID})
			logf("a runtime is still serving this profile (pid %d); log out through it", locked.PID)
			return 1
		}
		logf("profile lock: %v; logging out without it", err)
	} else {
		defer lock.Release()
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	// --server 只供诊断；撤销必须按已加密保存的凭据绑定信任范围。
	serverURL := ""
	if stored, err := identity.ReadCredentials(filepath.Join(*profileDir, identity.CredentialsFile), dataKey); err == nil && stored != nil {
		serverURL = stored.Server
	}
	restoreHTTP, err := serverhttp.Install(serverURL)
	if err != nil {
		logf("configure server certificates: %v", err)
		emit("error", map[string]any{"reason": "network_error"})
		return 1
	}
	defer restoreHTTP()
	identity.LogoutStored(ctx, *profileDir, *server, dataKey, func(line string) { logf("%s", line) })
	emit("done", nil)
	return 0
}
