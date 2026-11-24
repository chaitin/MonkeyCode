// [INPUT]: 依赖安装状态根、设备码授权、服务器 TLS 策略、独立凭据目录、可选内嵌引擎校验及既有 App 和隧道。
// [OUTPUT]: 接通独立登录、随包设计组件与进程退出；按登录输入或已保存账号限定 CA 范围，无需 Electron 或 stdin init。
// [POS]: Headless 命令编排；沿用设备目标、执行锁和业务协议，不迁移 Desktop 数据。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package main

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/app"
	"github.com/chaitin/MonkeyAI/runtime/internal/bundledengine"
	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/installation"
	"github.com/chaitin/MonkeyAI/runtime/internal/profilelock"
	"github.com/chaitin/MonkeyAI/runtime/internal/remote"
	"github.com/chaitin/MonkeyAI/runtime/internal/reporting"
	"github.com/chaitin/MonkeyAI/runtime/internal/serverhttp"
)

func standaloneFailure(err error) int {
	reason := "standalone_failed"
	var locked *profilelock.LockedError
	var oauth *identity.OAuthError
	switch {
	case errors.As(err, &locked):
		reason = "installation_busy"
	case errors.As(err, &oauth):
		reason = oauth.Code
	case errors.Is(err, os.ErrNotExist):
		reason = "installation_not_initialized"
	case errors.Is(err, context.Canceled):
		reason = "cancelled"
	default:
		for _, known := range []error{installation.ErrState, installation.ErrPermissions, installation.ErrAccount, bundledengine.ErrMissing, bundledengine.ErrInvalid, bundledengine.ErrInstalled,
			remote.ErrState, remote.ErrIdentity, remote.ErrCredentials, remote.ErrRevokePending} {
			if errors.Is(err, known) {
				reason = known.Error()
				break
			}
		}
	}
	logf("standalone: %s", reason)
	emit("error", map[string]any{"reason": reason})
	return 1
}

func standaloneLogin(root, server, expectedUser, name, expectedServerID string) int {
	normalized, err := identity.NormalizeServerURL(server)
	if err != nil {
		return standaloneFailure(&identity.OAuthError{Code: "invalid_server"})
	}
	i, err := installation.Acquire(root, true)
	if err != nil {
		return standaloneFailure(err)
	}
	defer i.Close()
	_ = os.Remove(filepath.Join(i.Root, runtimeStatusFile))
	if name == "" {
		name, err = os.Hostname()
		if err != nil || name == "" {
			name = "MonkeyAI Runtime"
		}
	}
	ctx, cancel := runtimeContext()
	defer cancel()
	restoreHTTP, err := serverhttp.Install(normalized)
	if err != nil {
		return standaloneFailure(err)
	}
	defer restoreHTTP()
	session, err := identity.AuthorizeDevice(ctx, identity.DeviceLoginOptions{
		ServerURL: normalized, MachineID: i.MachineID, ExecutionPublicKey: i.PublicKey(), DisplayName: name,
		Platform: runtime.GOOS, Arch: runtime.GOARCH, ExpectUser: expectedUser, ExpectServerID: expectedServerID,
		Scopes: []string{"device:bind", "device:publish", "session:report"},
		Authorize: func(info identity.DeviceVerification) {
			emit("authorize", map[string]any{"userCode": info.UserCode, "verificationUri": info.VerificationURI,
				"verificationUriComplete": info.VerificationURIComplete, "expiresIn": info.ExpiresIn})
		}, Log: func(line string) { logf("%s", line) },
	})
	if err != nil {
		return standaloneFailure(err)
	}
	saved, accepted := false, false
	var account installation.Account
	var dataLock *profilelock.Lock
	defer func() {
		if dataLock != nil {
			defer dataLock.Release()
		}
		if !accepted {
			if saved {
				cleanup, stop := context.WithTimeout(context.Background(), 30*time.Second)
				defer stop()
				identity.RevokeStoredCredentials(cleanup, i.CredentialsDir(account), i.DataKey, func(line string) { logf("%s", line) })
			} else {
				session.Discard()
			}
		}
	}()
	if ctx.Err() != nil {
		return standaloneFailure(ctx.Err())
	}
	grant := session.DeviceAuthorization()
	account, err = i.PrepareAccount(normalized, grant.ServerID, session.User.ID, name)
	if err != nil {
		return standaloneFailure(err)
	}
	dataLock, err = profilelock.Acquire(i.DataDir(account))
	if err != nil {
		return standaloneFailure(err)
	}
	if err = i.RememberAccount(account); err != nil {
		return standaloneFailure(err)
	}
	if err = session.Save(i.CredentialsDir(account), i.DataKey); err != nil {
		return standaloneFailure(err)
	}
	saved = true
	state, err := remote.OpenState(standaloneState(i, account))
	if err != nil {
		return standaloneFailure(err)
	}
	// 设备码授权是用户明确的发布授权；serve 只沿用已保存意图，不自行恢复撤销。
	if _, err = state.SetEnabled(true); err != nil {
		return standaloneFailure(err)
	}
	if ctx.Err() != nil {
		return standaloneFailure(ctx.Err())
	}
	if err = i.SelectAccount(account); err != nil {
		return standaloneFailure(err)
	}
	accepted = true
	emit("done", map[string]any{"machineId": i.MachineID, "serverId": grant.ServerID, "user": session.User, "stateDir": i.Root})
	return 0
}

func standaloneState(i *installation.Installation, a installation.Account) remote.StateOptions {
	return remote.StateOptions{ProfileDir: i.DataDir(a), CredentialsDir: i.CredentialsDir(a), ClientID: identity.RuntimeClientID,
		ServerURL: a.ServerURL, Identity: device.Identity{ServerID: a.ServerID, UserID: a.UserID, MachineID: i.MachineID},
		DataKey: i.DataKey, ExecutionSeed: i.ExecutionSeed}
}

func standaloneServe(ctx context.Context, root, engineBin, permissionMode string) int {
	if engineBin == "" && bundledengine.Available() {
		bundle, err := bundledengine.Current()
		if err != nil {
			return standaloneFailure(err)
		}
		executable, err := os.Executable()
		if err != nil {
			return standaloneFailure(err)
		}
		engineBin, err = bundle.InstalledEngine(executable)
		if err != nil {
			return standaloneFailure(err)
		}
	}
	i, err := installation.Acquire(root, false)
	if err != nil {
		return standaloneFailure(err)
	}
	defer i.Close()
	account, err := i.ActiveAccount()
	if err != nil {
		return standaloneFailure(err)
	}
	if _, err := i.Credentials(account); err != nil {
		return standaloneFailure(err)
	}
	// 安装根锁阻止切换账号，数据锁阻止同一执行目录被另一个宿主同时使用。
	lock, err := profilelock.Acquire(i.DataDir(account))
	if err != nil {
		return standaloneFailure(err)
	}
	defer lock.Release()
	if _, err := remote.OpenState(standaloneState(i, account)); err != nil {
		return standaloneFailure(err)
	}
	token := make([]byte, 32)
	if _, err := rand.Read(token); err != nil {
		return standaloneFailure(err)
	}
	_ = os.Remove(filepath.Join(i.Root, runtimeStatusFile))
	defer os.Remove(filepath.Join(i.Root, runtimeStatusFile))
	opts := app.Options{MachineID: i.MachineID, ProfileDir: i.DataDir(account), CredentialsDir: i.CredentialsDir(account),
		DeploymentMode: remote.Standalone, ExecutionSeed: i.ExecutionSeed, EngineBin: engineBin, PermissionMode: permissionMode,
		ServerURL: account.ServerURL, UserID: account.UserID, DeviceName: account.DisplayName, DataKey: i.DataKey,
		ClientVersion: app.Version, Platform: runtime.GOOS,
		Device: reporting.Device{Platform: runtime.GOOS, OSVersion: systemVersion(), Arch: runtime.GOARCH},
		Log:    func(line string) { logf("%s", line) }}
	hostToken := base64.RawURLEncoding.EncodeToString(token)
	var stopDesign func()
	defer func() {
		if stopDesign != nil {
			stopDesign()
		}
	}()
	return runRuntime(ctx, opts, hostToken, "", func(_ *app.App, port int) error {
		stopDesign = standaloneDesign(ctx, i.Root, port, hostToken, account.ServerURL)
		emit("ready", map[string]any{"version": app.Version, "machineId": i.MachineID, "deploymentMode": remote.Standalone})
		return nil
	}, observeStandalone(i, account))
}

func standaloneLogout(root string) int {
	i, err := installation.Acquire(root, false)
	if err != nil {
		return standaloneFailure(err)
	}
	defer i.Close()
	account, err := i.ActiveAccount()
	if err != nil {
		return standaloneFailure(err)
	}
	lock, err := profilelock.Acquire(i.DataDir(account))
	if err != nil {
		return standaloneFailure(err)
	}
	defer lock.Release()
	// 授权缺失时退出幂等；格式损坏或其他账号的凭据不能直接删除。
	file := filepath.Join(i.CredentialsDir(account), identity.CredentialsFile)
	if _, err := os.Stat(file); errors.Is(err, os.ErrNotExist) {
		emit("done", map[string]any{"machineId": i.MachineID})
		return 0
	}
	if _, err := i.OwnedCredentials(account); err != nil {
		return standaloneFailure(err)
	}
	restoreHTTP, err := serverhttp.Install(account.ServerURL)
	if err != nil {
		return standaloneFailure(err)
	}
	defer restoreHTTP()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	identity.RevokeStoredCredentials(ctx, i.CredentialsDir(account), i.DataKey, func(line string) { logf("%s", line) })
	if _, err := os.Stat(file); !errors.Is(err, os.ErrNotExist) {
		return standaloneFailure(installation.ErrAccount)
	}
	emit("done", map[string]any{"machineId": i.MachineID, "credentialsRemoved": true, "remoteRevocation": "attempted"})
	return 0
}
