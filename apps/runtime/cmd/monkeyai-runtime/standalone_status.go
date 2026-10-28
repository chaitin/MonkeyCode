// [INPUT]: 依赖安装身份、进程锁和执行进程的公开状态；系统安装查询由部署层切换到服务账号。
// [OUTPUT]: 提供显式状态根或自动定位的 status 与运行状态观测；不输出 token、密钥或本机认证地址。
// [POS]: Headless 的本机诊断入口；进程锁释放后不能把旧快照当作在线。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package main

import (
	"encoding/json"
	"errors"
	"flag"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/app"
	"github.com/chaitin/MonkeyAI/runtime/internal/bundledengine"
	"github.com/chaitin/MonkeyAI/runtime/internal/filelock"
	"github.com/chaitin/MonkeyAI/runtime/internal/installation"
	"github.com/chaitin/MonkeyAI/runtime/internal/profilelock"
	"github.com/chaitin/MonkeyAI/runtime/internal/remote"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

const runtimeStatusFile = "runtime-status.json"

type runtimeStatus struct {
	PID       int                  `json:"pid"`
	MachineID string               `json:"machineId"`
	ServerID  string               `json:"serverId"`
	UserID    string               `json:"userId"`
	UpdatedAt time.Time            `json:"updatedAt"`
	Remote    remote.ServiceStatus `json:"remote"`
}

func observeStandalone(i *installation.Installation, account installation.Account) func(*app.App) {
	lastPhase, lastReason := "", ""
	return func(a *app.App) {
		status := runtimeStatus{PID: os.Getpid(), MachineID: i.MachineID, ServerID: account.ServerID, UserID: account.UserID,
			UpdatedAt: time.Now().UTC(), Remote: a.RemoteStatus()}
		if err := store.WriteJSON(filepath.Join(i.Root, runtimeStatusFile), status); err != nil {
			logf("standalone status write failed")
			return
		}
		if status.Remote.Phase != lastPhase || status.Remote.Reason != lastReason {
			lastPhase, lastReason = status.Remote.Phase, status.Remote.Reason
			emit("remote", map[string]any{"status": status.Remote})
		}
	}
}

func standaloneStatus(args []string) int {
	flags := flag.NewFlagSet("status", flag.ContinueOnError)
	root := flags.String("state-dir", "", "standalone installation directory")
	if flags.Parse(args) != nil || flags.NArg() != 0 {
		return 2
	}
	if *root == "" {
		if bundledengine.Available() {
			return installedRuntimeStatus()
		}
		return 2
	}
	i, err := installation.Read(*root)
	if err != nil {
		return standaloneFailure(err)
	}
	out := map[string]any{"machineId": i.MachineID, "publicKey": i.PublicKey(), "stateDir": i.Root, "running": false}
	account, accountErr := i.ActiveAccount()
	if accountErr == nil {
		out["account"] = account
		_, err := i.Credentials(account)
		out["authorized"] = err == nil
	} else {
		out["authorized"] = false
		out["reason"] = accountErr.Error()
	}
	lockPath := filepath.Join(i.Root, profilelock.FileName)
	lock, err := filelock.TryLock(lockPath)
	if err == nil {
		lock.Release()
		emit("status", out)
		return 0
	}
	if !errors.Is(err, filelock.ErrBusy) {
		return standaloneFailure(err)
	}
	out["busy"] = true
	pidData, _ := os.ReadFile(lockPath)
	pid, _ := strconv.Atoi(strings.TrimSpace(string(pidData)))
	file, err := os.Open(filepath.Join(i.Root, runtimeStatusFile))
	if err == nil {
		defer file.Close()
		var current runtimeStatus
		if json.NewDecoder(io.LimitReader(file, 32*1024)).Decode(&current) == nil &&
			current.PID == pid && pid > 0 && current.MachineID == i.MachineID && accountErr == nil &&
			current.ServerID == account.ServerID && current.UserID == account.UserID {
			out["running"], out["pid"], out["observedAt"] = true, pid, current.UpdatedAt
			if age := time.Since(current.UpdatedAt); age >= 0 && age < 5*time.Second {
				out["remote"] = current.Remote
			} else {
				out["reason"] = "runtime_status_stale"
			}
		}
	}
	emit("status", out)
	return 0
}
