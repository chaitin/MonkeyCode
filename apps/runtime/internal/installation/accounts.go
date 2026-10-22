// [INPUT]: 依赖已确认账号、安装密钥、设备标识校验和持久原子写入。
// [OUTPUT]: 提供账号目录与凭据归属校验；执行须有 token，退出可清除已失效的本设备凭据。
// [POS]: 安装根到账号路径的映射；不从主机名合并设备，不导入 Desktop 目录。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package installation

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"

	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/chaitin/MonkeyAI/runtime/internal/tunnel"
)

type Account struct {
	ServerURL      string `json:"serverUrl"`
	ServerID       string `json:"serverId"`
	UserID         string `json:"userId"`
	DisplayName    string `json:"displayName"`
	DataDir        string `json:"dataDir"`
	CredentialsDir string `json:"credentialsDir"`
}

type accountConfig struct {
	Version  int       `json:"version"`
	Active   string    `json:"active"`
	Accounts []Account `json:"accounts"`
}

func accountKey(a Account) string { return a.ServerID + "/" + a.UserID }

func (i *Installation) PrepareAccount(server, serverID, userID, name string) (Account, error) {
	if i.lock == nil {
		return Account{}, ErrAccount
	}
	server, err := identity.NormalizeServerURL(server)
	a := Account{ServerURL: server, ServerID: serverID, UserID: userID, DisplayName: name,
		DataDir: "data/" + serverID + "/" + userID, CredentialsDir: "auth/" + serverID + "/" + userID}
	if err != nil || !validAccount(a) {
		return Account{}, ErrAccount
	}
	for _, relative := range []string{"data", "auth", "data/" + serverID, "auth/" + serverID, a.DataDir, a.CredentialsDir} {
		if err := privateDirectory(filepath.Join(i.Root, filepath.FromSlash(relative)), true); err != nil {
			return Account{}, err
		}
	}
	return a, nil
}

func validAccount(a Account) bool {
	server, err := identity.NormalizeServerURL(a.ServerURL)
	return err == nil && server == a.ServerURL && tunnel.ValidUUID(a.ServerID) && tunnel.ValidUUID(a.UserID) &&
		a.DisplayName != "" && len(a.DisplayName) <= 512 &&
		a.DataDir == "data/"+accountKey(a) && a.CredentialsDir == "auth/"+accountKey(a)
}

func (i *Installation) config() (accountConfig, error) {
	var config accountConfig
	err := readJSON(filepath.Join(i.Root, configFile), 64*1024, &config)
	if errors.Is(err, os.ErrNotExist) {
		return accountConfig{Version: 1}, nil
	}
	if err != nil {
		return config, err
	}
	if config.Version != 1 || len(config.Accounts) > 128 {
		return config, ErrAccount
	}
	seen := map[string]bool{}
	for _, account := range config.Accounts {
		key := accountKey(account)
		if !validAccount(account) || seen[key] {
			return config, ErrAccount
		}
		seen[key] = true
	}
	if config.Active != "" && !seen[config.Active] {
		return config, ErrAccount
	}
	return config, nil
}

func (i *Installation) ActiveAccount() (Account, error) {
	config, err := i.config()
	if err != nil {
		return Account{}, err
	}
	for _, account := range config.Accounts {
		if accountKey(account) == config.Active {
			for _, dir := range []string{i.DataDir(account), i.CredentialsDir(account)} {
				if err := privateDirectory(dir, false); err != nil {
					return Account{}, err
				}
			}
			return account, nil
		}
	}
	return Account{}, ErrAccount
}

// RememberAccount 先保存路径映射；凭据成功落盘后再切换当前账号。
func (i *Installation) RememberAccount(a Account) error { return i.saveAccount(a, false) }

func (i *Installation) SelectAccount(a Account) error { return i.saveAccount(a, true) }

func (i *Installation) saveAccount(a Account, active bool) error {
	if i.lock == nil || !validAccount(a) {
		return ErrAccount
	}
	config, err := i.config()
	if err != nil {
		return err
	}
	found := false
	for index, previous := range config.Accounts {
		if accountKey(previous) == accountKey(a) {
			if previous.ServerURL != a.ServerURL {
				return ErrAccount
			}
			config.Accounts[index] = a
			found = true
		}
	}
	if !found {
		if len(config.Accounts) >= 128 {
			return ErrAccount
		}
		config.Accounts = append(config.Accounts, a)
	}
	if active {
		config.Active = accountKey(a)
	}
	data, err := json.MarshalIndent(config, "", "  ")
	if err != nil {
		return ErrAccount
	}
	return store.WriteDurable(filepath.Join(i.Root, configFile), data)
}

func (i *Installation) DataDir(a Account) string {
	return filepath.Join(i.Root, filepath.FromSlash(a.DataDir))
}
func (i *Installation) CredentialsDir(a Account) string {
	return filepath.Join(i.Root, filepath.FromSlash(a.CredentialsDir))
}

// Credentials 在启动和退出前确认专用授权归属；缺失、损坏和不匹配均不降级。
func (i *Installation) Credentials(a Account) (*identity.Credentials, error) {
	value, err := i.OwnedCredentials(a)
	if err == nil && value.Tokens == nil {
		return nil, ErrAccount
	}
	return value, err
}

// OwnedCredentials 只确认归属，允许退出时清除已失效但仍属于本设备的凭据。
func (i *Installation) OwnedCredentials(a Account) (*identity.Credentials, error) {
	if !validAccount(a) {
		return nil, ErrAccount
	}
	value, err := identity.ReadStoredCredentials(i.CredentialsDir(a), i.DataKey)
	if err != nil || value == nil || value.ClientID != identity.RuntimeClientID || value.UserID != a.UserID ||
		value.Server != a.ServerURL || value.DeviceGrant == nil || value.DeviceGrant.ServerID != a.ServerID ||
		value.DeviceGrant.MachineID != i.MachineID {
		return nil, ErrAccount
	}
	return value, nil
}
