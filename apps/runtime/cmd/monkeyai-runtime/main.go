// monkeyai-runtime 是 MonkeyAI 的 Go 内核（docs/RUNTIME-ARCHITECTURE.md）。三个子命令：
//
//	serve  --profile-dir <dir> --engine-bin <path>   stdin 第一行收 init（参数、数据密钥、token），起本机 HTTP 面，stdout 报 ready
//	login  --server <url> --profile-dir <dir>         OAuth 登录，凭据写进 profile（待实现）
//	logout --profile-dir <dir>                        撤销凭据（待实现）
//
// 密钥与 token 不走环境变量、不落盘、不进日志；日志只写 stderr。
package main

import (
	"context"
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
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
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
	case "login", "logout":
		logf("%s is not implemented yet", os.Args[1])
		os.Exit(2)
	case "version", "--version":
		fmt.Println(app.Version)
	default:
		fmt.Fprintf(os.Stderr, "unknown command %q\n", os.Args[1])
		os.Exit(2)
	}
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

	dataKey, _ := boot.DataKeyBytes()
	a, err := app.New(app.Options{ProfileDir: *profileDir, EngineBin: *engineBin, PermissionMode: *permissionMode, ServerURL: boot.ServerURL, UserID: boot.UserID, DeviceName: boot.DeviceName, ClientVersion: boot.ClientVersion, Platform: boot.Platform, DataKey: dataKey, Credentials: boot.Credentials, Log: func(line string) { logf("%s", line) }})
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
		ACP: func(ws *websocket.Conn) {
			logf("acp connection opened (websocket)")
			conn := a.Connect(ctx, &httpserver.WebSocketTransport{Conn: ws})
			go func() {
				<-conn.Closed()
				server.Forget(ws)
				logf("acp connection closed (websocket)")
			}()
		},
		Files:      files.Serve,
		Capability: a.CapabilityTarget,
	})
	if err != nil {
		logf("http listen failed: %v", err)
		return 1
	}
	a.AttachHTTP("http://127.0.0.1:"+strconv.Itoa(server.Port), files)
	// token 只在 init 里，不进日志
	logf("http listening on 127.0.0.1:%d", server.Port)
	if err := host.WriteReady(os.Stdout, app.Version, server.Port); err != nil {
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
