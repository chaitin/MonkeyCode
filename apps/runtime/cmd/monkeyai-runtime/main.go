/**
 * [INPUT]: 依赖宿主握手、身份子命令与 App。
 * [OUTPUT]: 提供运行时命令入口和本机 HTTP 服务。
 * [POS]: 将宿主设备信息交给组合根。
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
//	login  --server <url> [--profile-dir <dir>] [--no-browser] [--desktop-return <url>] [--lang zh-CN|en-US] [--user <id>]
//	       stdin 第一行收 {"type":"init","dataKey"?}；stdout 先报 {"event":"authorize","url"}。
//	       给了 --profile-dir（独立运行，init 里必须有 dataKey）就直接落盘，之后不看 stdin，取消靠信号；
//	       没给（desktop 托管：登录的是谁决定 profile）则宿主要一直拿着 stdin（关闭即取消），拿到用户后报
//	       {"event":"user","user"}，等 stdin 的 {"type":"save","profileDir","dataKey"} 再落盘。
//	       完成后报 {"event":"done","user"}，失败报 {"event":"error","reason"}，reason 只有错误码
//	       --desktop-return 由已注册系统协议的桌面宿主传入，回调页提示打开 MonkeyAI
//	logout --profile-dir <dir> [--server <url>]
//	       stdin 第一行收 {"type":"init","dataKey"}；撤销网关密钥与 token、删凭据文件，stdout 报 done。
//	       这个 profile 还有 serve 在跑（runtime.lock 被占）就不替它收尾：报 {"event":"error","reason":"runtime_running","pid"} 以 1 退出
//	version
//
// --profile-dir 缺省取 MONKEYAI_PROFILE_DIR，--engine-bin 缺省取 MONKEYAI_OHMYAGENT_BIN。
// 退出码：0 成功，1 失败，2 参数、init 或 save 行不对。密钥与 token 不走环境变量、不落盘、不进日志；日志只写 stderr。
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
	"strconv"
	"syscall"
	"time"

	"github.com/coder/websocket"

	"github.com/chaitin/MonkeyAI/runtime/internal/app"
	"github.com/chaitin/MonkeyAI/runtime/internal/host"
	"github.com/chaitin/MonkeyAI/runtime/internal/httpserver"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/profilelock"
)

// 宿主等 10 秒后强杀并在同一 profile 上拉起新进程；必须更早自行退出，避免两个运行时并存
const shutdownDeadline = 9 * time.Second

func logf(format string, args ...any) {
	fmt.Fprintf(os.Stderr, "[runtime] "+format+"\n", args...)
}

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "usage: monkeyai-runtime serve|login|logout [flags]")
		os.Exit(2)
	}
	switch os.Args[1] {
	case "serve":
		os.Exit(serve(os.Args[2:]))
	case "login":
		os.Exit(login(os.Args[2:]))
	case "logout":
		os.Exit(logout(os.Args[2:]))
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
	flags := flag.NewFlagSet("login", flag.ContinueOnError)
	server := flags.String("server", "", "control plane URL")
	profileDir := flags.String("profile-dir", os.Getenv("MONKEYAI_PROFILE_DIR"), "profile directory; leave it empty to let the host choose one after the user is known")
	noBrowser := flags.Bool("no-browser", false, "do not open the system browser; the host or the user opens the authorize URL from stdout")
	desktopReturn := flags.String("desktop-return", "", "desktop return URL: fixed modern or legacy application link")
	lang := flags.String("lang", "zh-CN", "language of the browser landing page: zh-CN or en-US")
	expectUser := flags.String("user", "", "the account that must sign in (re-login); any other user fails with user_mismatch")
	if err := flags.Parse(args); err != nil {
		return 2
	}
	if *server == "" {
		logf("login needs --server")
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
	// 之后的行只认 save 指令。独立运行（目录定了）不再看 stdin：管道关了也接着等浏览器，取消靠信号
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
		ServerURL:     *server,
		Authorize:     func(url string) { emit("authorize", map[string]any{"url": url}) },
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
	if err := flags.Parse(args); err != nil {
		return 2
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
	identity.LogoutStored(ctx, *profileDir, *server, dataKey, func(line string) { logf("%s", line) })
	emit("done", nil)
	return 0
}

func serve(args []string) int {
	flags := flag.NewFlagSet("serve", flag.ContinueOnError)
	profileDir := flags.String("profile-dir", os.Getenv("MONKEYAI_PROFILE_DIR"), "profile directory")
	engineBin := flags.String("engine-bin", os.Getenv("MONKEYAI_OHMYAGENT_BIN"), "engine executable")
	permissionMode := flags.String("permission-mode", "auto", "default permission mode")
	if err := flags.Parse(args); err != nil {
		return 2
	}
	if *profileDir == "" {
		logf("missing --profile-dir (or MONKEYAI_PROFILE_DIR)")
		return 2
	}
	boot, err := host.ReadInit(os.Stdin)
	if err != nil {
		logf("%v", err)
		return 2
	}
	if _, err := boot.DataKeyBytes(); err != nil {
		logf("%v", err)
		return 2
	}
	if err := os.MkdirAll(*profileDir, 0o700); err != nil {
		logf("profile dir: %v", err)
		return 1
	}
	// 同一 profile 同时只能有一个运行时（两个一起改会话、草稿与凭据文件会互相覆盖）：
	// 被占着（多半是正在退出的旧进程）就报 profile_locked 退出，宿主按退避重试
	lock, err := profilelock.Acquire(*profileDir)
	if err != nil {
		var locked *profilelock.LockedError
		if errors.As(err, &locked) {
			emit("error", map[string]any{"reason": "profile_locked", "pid": locked.PID})
			logf("profile is in use by another runtime (pid %d)", locked.PID)
			return 1
		}
		logf("profile lock: %v", err)
		return 1
	}
	defer lock.Release()

	dataKey, _ := boot.DataKeyBytes()
	a, err := app.New(app.Options{MachineID: boot.MachineID, Device: boot.Device, ProfileDir: *profileDir, EngineBin: *engineBin, PermissionMode: *permissionMode, ServerURL: boot.ServerURL, UserID: boot.UserID, DeviceName: boot.DeviceName, ClientVersion: boot.ClientVersion, Platform: boot.Platform, DataKey: dataKey, Credentials: boot.Credentials, Log: func(line string) { logf("%s", line) }})
	if err != nil {
		logf("start failed: %v", err)
		return 1
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var origins []string
	if boot.WebOrigin != "" {
		origins = append(origins, boot.WebOrigin)
	}
	files := httpserver.NewWorkspaceFiles(a.WorkspaceCwd)
	var server *httpserver.Server
	server, err = httpserver.Start(httpserver.Options{
		Origins: origins,
		Token:   boot.Token,
		Log:     func(line string) { logf("%s", line) },
		ACP: func(ws *websocket.Conn, page bool) {
			logf("acp connection opened (websocket)")
			conn := a.Connect(ctx, &httpserver.WebSocketTransport{Conn: ws}, page)
			go func() {
				<-conn.Closed()
				server.Forget(ws)
				logf("acp connection closed (websocket)")
			}()
		},
		Files:           files.Serve,
		Terminal:        a.LocalTerminalHTTP,
		Capability:      a.CapabilityTarget,
		DesignResources: a.DesignResourceHTTP,
	})
	if err != nil {
		logf("http listen failed: %v", err)
		return 1
	}
	a.AttachHTTP("http://127.0.0.1:"+strconv.Itoa(server.Port), files)
	a.EnableTerminalHTTP()
	// token 只在 init 里，不进日志
	logf("http listening on 127.0.0.1:%d", server.Port)
	if err := host.WriteReady(os.Stdout, app.Version, server.Port, a.CredentialsHandoff()); err != nil {
		logf("ready: %v", err)
		return 1
	}

	// stdin 关闭说明宿主走了，和 SIGTERM 一样收尾
	stdinClosed := make(chan struct{})
	go func() {
		buffer := make([]byte, 1024)
		for {
			if _, err := os.Stdin.Read(buffer); err != nil {
				close(stdinClosed)
				return
			}
		}
	}()
	signals := make(chan os.Signal, 1)
	signal.Notify(signals, syscall.SIGTERM, syscall.SIGINT)
	select {
	case <-signals:
	case <-stdinClosed:
	}
	logf("shutting down")
	done := make(chan struct{})
	go func() {
		// 先停 HTTP 面：不再接受新连接，已连上的立即断开，客户端随即开始重连
		server.Close()
		shutdownCtx, cancelShutdown := context.WithTimeout(context.Background(), shutdownDeadline-time.Second)
		defer cancelShutdown()
		a.Shutdown(shutdownCtx)
		close(done)
	}()
	select {
	case <-done:
		return 0
	case <-time.After(shutdownDeadline):
		logf("shutdown deadline reached, exiting")
		return 1
	}
}

var _ jsonrpc.Transport = (*httpserver.WebSocketTransport)(nil)
