// [INPUT]: 依赖单文件内嵌的 Node 与设计入口、runtime 私有端点和内置 CA。
// [OUTPUT]: 通过匿名管道交付启动凭据，收回退出进程，并在异常退出后退避重启。
// [POS]: 独立 runtime 的可选设计宿主；正式发行随程序切换组件，普通任务独立启动。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/app"
	"github.com/chaitin/MonkeyAI/runtime/internal/bundledengine"
	"github.com/chaitin/MonkeyAI/runtime/internal/serverhttp"
)

func standaloneDesign(ctx context.Context, stateDir string, port int, token, server string) func() {
	if runtime.GOOS != "linux" {
		return func() {}
	}
	ctx, stop := context.WithCancel(ctx)
	done := make(chan struct{})
	go func() {
		defer close(done)
		delay := time.Second
		for ctx.Err() == nil {
			started := time.Now()
			directory := "/opt/monkeyai/design"
			var err error
			if bundledengine.Available() {
				directory, err = bundledengine.PrepareDesign(ctx, stateDir)
			} else if _, err = os.Stat(filepath.Join(directory, "design.cjs")); errors.Is(err, os.ErrNotExist) {
				return
			}
			if err == nil && ctx.Err() == nil {
				err = runDesignProvider(ctx, directory, port, token, server)
			}
			if ctx.Err() != nil {
				return
			}
			if time.Since(started) >= time.Minute {
				delay = time.Second
			}
			logf("design component exited (%v), retrying in %v", err, delay)
			select {
			case <-ctx.Done():
				return
			case <-time.After(delay):
			}
			delay = min(30*time.Second, 2*delay)
		}
	}()
	return func() { stop(); <-done }
}

func runDesignProvider(ctx context.Context, directory string, port int, token, server string) error {
	cmd := exec.CommandContext(ctx, filepath.Join(directory, "monkeyai-node"), filepath.Join(directory, "design.cjs"), "--standalone")
	cmd.Dir = directory
	cmd.Env = []string{"PATH=/usr/bin:/bin", "NODE_ENV=production"}
	for _, key := range []string{"HOME", "LANG", "LC_ALL", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy"} {
		if value, ok := os.LookupEnv(key); ok {
			cmd.Env = append(cmd.Env, key+"="+value)
		}
	}
	cmd.Stdout, cmd.Stderr = os.Stderr, os.Stderr
	pipe, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	defer pipe.Close()
	cmd.Cancel = pipe.Close
	cmd.WaitDelay = 3 * time.Second
	if err := cmd.Start(); err != nil {
		return err
	}
	// 父进程异常退出也会关闭管道。运行期间保留写端，让子进程通过 EOF 感知宿主退出。
	config := map[string]any{"version": app.Version, "ca": serverhttp.Certificates(), "serverUrl": server, "endpoint": map[string]string{"httpBase": fmt.Sprintf("http://127.0.0.1:%d", port), "token": token}}
	if err := json.NewEncoder(pipe).Encode(config); err != nil {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		return err
	}
	return cmd.Wait()
}
