// [INPUT]: 依赖启动配置、宿主握手和时区更新、服务器 TLS 策略、App、本机 HTTP/设计资源服务与退出信号。
// [OUTPUT]: 向 stderr 记录启动阶段，就绪前支持慢启动栈采样；绑定本机交付 MCP，提供托管和独立 serve 共用的启动、服务端 CA 范围及有界收尾。
// [POS]: 两种部署方式共享执行生命周期；只有托管入口把 stdin EOF 解释为退出。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package main

import (
	"context"
	"errors"
	"flag"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/app"
	"github.com/chaitin/MonkeyAI/runtime/internal/host"
	"github.com/chaitin/MonkeyAI/runtime/internal/httpserver"
	"github.com/chaitin/MonkeyAI/runtime/internal/profilelock"
	"github.com/chaitin/MonkeyAI/runtime/internal/serverhttp"
	"github.com/coder/websocket"
)

func specified(flags *flag.FlagSet, names ...string) bool {
	found := false
	flags.Visit(func(value *flag.Flag) {
		for _, name := range names {
			if value.Name == name {
				found = true
			}
		}
	})
	return found
}

func runtimeContext() (context.Context, context.CancelFunc) {
	return signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
}

func serve(args []string) int {
	flags := flag.NewFlagSet("serve", flag.ContinueOnError)
	profileDir := flags.String("profile-dir", os.Getenv("MONKEYAI_PROFILE_DIR"), "profile directory")
	stateDir := flags.String("state-dir", "", "standalone installation directory")
	engineBin := flags.String("engine-bin", os.Getenv("MONKEYAI_OHMYAGENT_BIN"), "engine executable")
	permissionMode := flags.String("permission-mode", "auto", "default permission mode")
	if err := flags.Parse(args); err != nil {
		return 2
	}
	ctx, cancel := runtimeContext()
	defer cancel()
	if *stateDir != "" {
		if specified(flags, "profile-dir") || flags.NArg() != 0 {
			emit("error", map[string]any{"reason": "invalid_standalone_options"})
			return 2
		}
		return standaloneServe(ctx, *stateDir, *engineBin, *permissionMode)
	}
	if *profileDir == "" {
		logf("missing --profile-dir (or MONKEYAI_PROFILE_DIR)")
		return 2
	}
	logf("startup: waiting for desktop init pid=%d", os.Getpid())
	reader := host.NewReader(os.Stdin)
	boot, err := host.ReadInit(reader)
	if err != nil {
		logf("%v", err)
		return 2
	}
	dataKey, err := boot.DataKeyBytes()
	if err != nil {
		logf("%v", err)
		return 2
	}
	logf("startup: acquiring profile lock")
	if err := os.MkdirAll(*profileDir, 0o700); err != nil {
		logf("profile dir: %v", err)
		return 1
	}
	lock, err := profilelock.Acquire(*profileDir)
	if err != nil {
		var locked *profilelock.LockedError
		if errors.As(err, &locked) {
			emit("error", map[string]any{"reason": "profile_locked", "pid": locked.PID})
		}
		logf("profile lock: %v", err)
		return 1
	}
	defer lock.Release()
	var zone host.DeviceZone
	zone.Set(boot.Device.Timezone)
	go func() {
		zone.ReadUpdates(reader)
		cancel()
	}()
	opts := app.Options{MachineID: boot.MachineID, Device: boot.Device, ScheduleZone: zone.Name, ProfileDir: *profileDir, EngineBin: *engineBin,
		PermissionMode: *permissionMode, BotToken: boot.BotToken, BotProjectRoot: boot.BotProjectRoot, ServerURL: boot.ServerURL, UserID: boot.UserID, DeviceName: boot.DeviceName,
		ClientVersion: boot.ClientVersion, Platform: boot.Platform, DataKey: dataKey, Credentials: boot.Credentials,
		Log: func(line string) { logf("%s", line) }}
	return runRuntime(ctx, opts, boot.Token, boot.WebOrigin, func(a *app.App, port int) error {
		return host.WriteReady(os.Stdout, app.Version, port, a.CredentialsHandoff())
	}, nil)
}

func runRuntime(ctx context.Context, opts app.Options, token, origin string, ready func(*app.App, int) error, observe func(*app.App)) (code int) {
	stopTrace := watchRuntimeStartup()
	defer stopTrace()
	logf("startup: configuring server certificates")
	restoreHTTP, err := serverhttp.Install(opts.ServerURL)
	if err != nil {
		logf("configure server certificates: %v", err)
		return 1
	}
	defer restoreHTTP()
	logf("startup: initializing runtime services")
	a, err := app.New(opts)
	if err != nil {
		logf("start failed: %v", err)
		emit("error", map[string]any{"reason": "runtime_start_failed"})
		return 1
	}
	var server *httpserver.Server
	defer func() {
		stopTrace()
		logf("shutting down")
		done := make(chan struct{})
		go func() {
			shutdownCtx, cancel := context.WithTimeout(context.Background(), shutdownDeadline-time.Second)
			defer cancel()
			// HTTP 的关闭也计入总预算，不能在开始 9 秒计时前另外等待。
			if server != nil {
				server.Close()
			}
			a.Shutdown(shutdownCtx)
			close(done)
		}()
		select {
		case <-done:
		case <-time.After(shutdownDeadline):
			logf("shutdown deadline reached, exiting")
			code = 1
		}
	}()
	var origins []string
	if origin != "" {
		origins = append(origins, origin)
	}
	logf("startup: starting local HTTP server")
	files := httpserver.NewWorkspaceFiles(a.WorkspaceCwd)
	server, err = httpserver.Start(httpserver.Options{
		Knowledge: http.HandlerFunc(a.KnowledgeHTTP),
		Schedules: http.HandlerFunc(a.ScheduleHTTP),
		Skills:    http.HandlerFunc(a.SkillHTTP),
		Bot:       a.BotHandler(token),
		Origins:   origins, Token: token, Log: func(line string) { logf("%s", line) },
		ACP: func(ws *websocket.Conn, page bool) {
			logf("acp connection opened (websocket)")
			conn := a.Connect(ctx, &httpserver.WebSocketTransport{Conn: ws}, page)
			go func() {
				<-conn.Closed()
				server.Forget(ws)
				logf("acp connection closed (websocket)")
			}()
		}, Files: files.Serve, Terminal: a.LocalTerminalHTTP, Capability: a.CapabilityTarget, DesignResources: a.DesignResourceHTTP,
	})
	if err != nil {
		logf("http listen failed: %v", err)
		return 1
	}
	a.AttachHTTP("http://127.0.0.1:"+strconv.Itoa(server.Port), files)
	a.EnableTerminalHTTP()
	logf("http listening on 127.0.0.1:%d", server.Port)
	logf("startup: reporting ready")
	if err := ready(a, server.Port); err != nil {
		logf("ready: %v", err)
		return 1
	}
	stopTrace()
	if observe != nil {
		observe(a)
	}
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return 0
		case <-ticker.C:
			if observe != nil {
				observe(a)
			}
		}
	}
}
