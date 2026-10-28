// [INPUT]: 依赖平台权限校验、目录外维护锁、持久原子写入和安装进程锁。
// [OUTPUT]: 提供独立安装的创建、读取、关闭及设备公钥；秘密不参与 JSON 输出。
// [POS]: Headless 的受限文件密钥来源；已有身份损坏或缺失时停止，不生成另一台设备。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package installation

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"

	"github.com/chaitin/MonkeyAI/runtime/internal/profilelock"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/chaitin/MonkeyAI/runtime/internal/tunnel"
	"github.com/google/uuid"
)

const (
	secretsFile = "installation.key"
	configFile  = "accounts.json"
)

var (
	ErrState       = errors.New("installation_state_unavailable")
	ErrPermissions = errors.New("installation_permissions_required")
	ErrAccount     = errors.New("installation_account_unavailable")
)

type secrets struct {
	Version       int    `json:"version"`
	MachineID     string `json:"machineId"`
	DataKey       []byte `json:"dataKey"`
	ExecutionSeed []byte `json:"executionSeed"`
}

// Installation 的数据密钥不通过配置、环境变量或公开输出传递。
type Installation struct {
	Root               string `json:"-"`
	MachineID          string `json:"machineId"`
	DataKey            []byte `json:"-"`
	ExecutionSeed      []byte `json:"-"`
	lock               *profilelock.Lock
	releaseMaintenance func()
}

// MaintenanceLockPath 独立于状态根生命周期；purge 后也保留同一个锁文件。
func MaintenanceLockPath(root string) string { return filepath.Clean(root) + ".maintenance.lock" }

// Acquire 为登录、serve 或 logout 持有安装锁；status 只调用 Read。
func Acquire(root string, create bool) (*Installation, error) {
	if root == "" {
		return nil, ErrState
	}
	root, err := filepath.Abs(root)
	if err != nil {
		return nil, ErrState
	}
	// 先拒绝不安全的已有目录；缺失目录必须在取得维护锁后才能创建。
	if err := privateDirectory(root, false); err != nil && !(create && errors.Is(err, os.ErrNotExist)) {
		return nil, err
	}
	releaseMaintenance, err := acquireMaintenance(root)
	if err != nil {
		return nil, err
	}
	retained := false
	defer func() {
		if !retained {
			releaseMaintenance()
		}
	}()
	root, err = prepareRoot(root, create)
	if err != nil {
		return nil, err
	}
	lock, err := profilelock.Acquire(root)
	if err != nil {
		return nil, err
	}
	i, err := load(root)
	if create && errors.Is(err, os.ErrNotExist) {
		// 仅接受空安装根。删除密钥但保留数据时不能静默重建身份。
		entries, readErr := os.ReadDir(root)
		if readErr != nil {
			err = ErrState
		} else {
			for _, entry := range entries {
				if entry.Name() != profilelock.FileName {
					readErr = ErrState
				}
			}
			if readErr == nil {
				i, err = initialize(root)
			} else {
				err = readErr
			}
		}
	}
	if err != nil {
		lock.Release()
		return nil, err
	}
	i.lock = lock
	i.releaseMaintenance = releaseMaintenance
	retained = true
	return i, nil
}

func Read(root string) (*Installation, error) {
	root, err := prepareRoot(root, false)
	if err != nil {
		return nil, err
	}
	return load(root)
}

func prepareRoot(root string, create bool) (string, error) {
	if root == "" {
		return "", ErrState
	}
	absolute, err := filepath.Abs(root)
	if err != nil {
		return "", ErrState
	}
	if err := privateDirectory(absolute, create); err != nil {
		return "", err
	}
	return absolute, nil
}

func initialize(root string) (*Installation, error) {
	value := secrets{Version: 1, MachineID: uuid.NewString(), DataKey: make([]byte, 32), ExecutionSeed: make([]byte, ed25519.SeedSize)}
	if _, err := rand.Read(value.DataKey); err != nil {
		return nil, ErrState
	}
	if _, err := rand.Read(value.ExecutionSeed); err != nil {
		return nil, ErrState
	}
	data, err := json.Marshal(value)
	if err != nil {
		return nil, ErrState
	}
	if err := store.WriteDurable(filepath.Join(root, secretsFile), data); err != nil {
		return nil, ErrState
	}
	return load(root)
}

func load(root string) (*Installation, error) {
	var value secrets
	if err := readJSON(filepath.Join(root, secretsFile), 4096, &value); err != nil {
		return nil, err
	}
	if value.Version != 1 || !tunnel.ValidUUID(value.MachineID) || len(value.DataKey) != 32 || len(value.ExecutionSeed) != ed25519.SeedSize {
		return nil, ErrState
	}
	return &Installation{Root: root, MachineID: value.MachineID, DataKey: value.DataKey, ExecutionSeed: value.ExecutionSeed}, nil
}

func (i *Installation) Close() {
	if i.lock != nil {
		i.lock.Release()
		i.lock = nil
	}
	if i.releaseMaintenance != nil {
		i.releaseMaintenance()
		i.releaseMaintenance = nil
	}
}

func (i *Installation) PublicKey() string {
	key := ed25519.NewKeyFromSeed(i.ExecutionSeed)
	return base64.RawURLEncoding.EncodeToString(key.Public().(ed25519.PublicKey))
}

// readJSON 不修复已有权限，不读取设备文件、链接或无界配置。
func readJSON(path string, limit int64, value any) error {
	info, err := os.Lstat(path)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Size() > limit {
		return ErrState
	}
	if err := checkPrivate(path, info); err != nil {
		return err
	}
	file, err := os.Open(path)
	if err != nil {
		return ErrState
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, limit+1))
	if err != nil || int64(len(data)) > limit {
		return ErrState
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if decoder.Decode(value) != nil || decoder.Decode(new(any)) != io.EOF {
		return ErrState
	}
	return nil
}
