// [INPUT]: 依赖管理员拥有的固定安装目录、SHA-256、原子持久写入及 systemd 配置格式。
// [OUTPUT]: 校验版本与安装记录；替换待切换版本前归一化入口，确保每个中断点可恢复。
// [POS]: 部署文件边界；不读取或改写设备私钥和 OAuth 凭据。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package deployment

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/bundledengine"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

var safeVersion = regexp.MustCompile(`^[0-9][0-9A-Za-z._-]{0,79}$`)
var safeDigest = regexp.MustCompile(`^[a-f0-9]{64}$`)

const unitMarker = "# Managed by MonkeyAI runtime installer.\n"

func controlledDirectory(path string, mode os.FileMode, uid, gid int) error {
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		temporary, createErr := os.MkdirTemp(filepath.Dir(path), ".monkeyai-install-")
		if createErr != nil {
			return createErr
		}
		defer os.Remove(temporary)
		if err := os.Chown(temporary, uid, gid); err != nil {
			return err
		}
		if err := os.Chmod(temporary, mode); err != nil {
			return err
		}
		if _, err := os.Lstat(path); !errors.Is(err, os.ErrNotExist) {
			return ErrConflict
		}
		if err := os.Rename(temporary, path); err != nil {
			return err
		}
		if err := syncDirectory(filepath.Dir(path)); err != nil {
			return err
		}
		info, err = os.Lstat(path)
	}
	if err != nil {
		return err
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 || info.Mode().Perm() != mode || !owned(info, uid, gid) {
		return errors.New("installation_directory_conflict")
	}
	return nil
}

func syncDirectory(path string) error {
	dir, err := os.Open(path)
	if err != nil {
		return err
	}
	defer dir.Close()
	return dir.Sync()
}

// OlderVersion 复用安装版本顺序；未知格式只允许同版本。
func OlderVersion(candidate, installed string) bool {
	left, right := strings.Split(candidate, "."), strings.Split(installed, ".")
	if len(left) != 3 || len(right) != 3 {
		return candidate != installed
	}
	for index := range left {
		a, errA := strconv.ParseUint(left[index], 10, 64)
		b, errB := strconv.ParseUint(right[index], 10, 64)
		if errA != nil || errB != nil {
			return candidate != installed
		}
		if a != b {
			return a < b
		}
	}
	return false
}

func readAdminFile(path string, limit int64) ([]byte, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, conflict(path, "必须是普通文件，不能是目录或软链接")
	}
	if info.Size() > limit {
		return nil, conflict(path, "文件大小超过安装配置上限")
	}
	if info.Mode().Perm()&0022 != 0 || !owned(info, os.Geteuid(), os.Getegid()) {
		return nil, conflict(path, "文件须归安装管理员所有，且不允许组或其他用户写入")
	}
	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	opened, err := file.Stat()
	if err != nil {
		return nil, err
	}
	if !os.SameFile(info, opened) {
		return nil, conflict(path, "文件在读取期间被替换")
	}
	data, err := io.ReadAll(io.LimitReader(file, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > limit {
		return nil, conflict(path, "文件大小超过安装配置上限")
	}
	return data, nil
}

func validPackage(p *Package) bool {
	return p == nil || safeVersion.MatchString(p.Version) && safeDigest.MatchString(p.SHA256) && p.Size > 0 && p.Size <= 1<<30
}

func (m *Manager) readRecord() (*Record, error) {
	path := filepath.Join(m.Paths.Config, "install.json")
	data, err := readAdminFile(path, 32768)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	// UID/GID 0 对 root 是有效值。缺失或 null 的字段仍须拒绝。
	record := Record{Account: Account{UID: -1, GID: -1}}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&record) != nil || decoder.Decode(new(any)) != io.EOF {
		return nil, conflict(path, "安装记录的 JSON 格式或字段不受当前版本支持")
	}
	if record.Schema != 1 {
		return nil, conflict(path, "安装记录的 schema 版本不受支持（需要 1）")
	}
	// 此前有效安装记录只可能由 systemd 安装器生成。
	if record.ServiceMode == "" {
		record.ServiceMode = ServiceSystemd
	}
	if record.ServiceMode != ServiceSystemd && record.ServiceMode != ServiceManual || record.ServiceMode == ServiceManual && record.RestartAfterUpgrade {
		return nil, conflict(path, "安装记录的服务托管方式或恢复标记无效")
	}
	if record.Account.Name == "" || record.Account.Home == "" || record.Account.Shell == "" {
		return nil, conflict(path, "安装记录缺少运行账号信息（name、home 或 shell），无法确认运行身份")
	}
	if !validAccount(record.Account) {
		return nil, conflict(path, "安装记录中的运行账号字段无效")
	}
	if !validPackage(record.Active) || !validPackage(record.Pending) {
		return nil, conflict(path, "安装记录中的程序版本、SHA-256 或大小无效")
	}
	return &record, nil
}

func (m *Manager) saveRecord(record *Record) error {
	data, err := json.MarshalIndent(record, "", "  ")
	if err != nil {
		return err
	}
	return store.WriteDurable(filepath.Join(m.Paths.Config, "install.json"), data)
}

func packageFile(path, version string) (Package, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return Package{}, err
	}
	if !info.Mode().IsRegular() || info.Size() < 1 || info.Size() > 1<<30 || !safeVersion.MatchString(version) {
		return Package{}, ErrConflict
	}
	file, err := os.Open(path)
	if err != nil {
		return Package{}, err
	}
	defer file.Close()
	hash := sha256.New()
	n, err := io.Copy(hash, io.LimitReader(file, info.Size()+1))
	if err != nil || n != info.Size() {
		return Package{}, ErrConflict
	}
	return Package{Version: version, SHA256: hex.EncodeToString(hash.Sum(nil)), Size: n}, nil
}

func copyProgram(source, destination string, p Package) error {
	if err := bundledengine.VerifyFile(destination, p.SHA256, p.Size); err == nil {
		info, err := os.Lstat(destination)
		if err != nil || info.Mode().Perm() != 0755 || !owned(info, os.Geteuid(), os.Getegid()) {
			return ErrConflict
		}
		return nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	input, err := os.Open(source)
	if err != nil {
		return err
	}
	defer input.Close()
	output, err := os.CreateTemp(filepath.Dir(destination), ".runtime-")
	if err != nil {
		return err
	}
	defer os.Remove(output.Name())
	defer output.Close()
	hash := sha256.New()
	n, err := io.Copy(io.MultiWriter(output, hash), io.LimitReader(input, p.Size+1))
	if err != nil || n != p.Size || hex.EncodeToString(hash.Sum(nil)) != p.SHA256 {
		return bundledengine.ErrInvalid
	}
	if err := output.Chmod(0755); err != nil {
		return err
	}
	if err := output.Sync(); err != nil {
		return err
	}
	if err := output.Close(); err != nil {
		return err
	}
	if err := os.Rename(output.Name(), destination); err != nil {
		return err
	}
	return syncDirectory(filepath.Dir(destination))
}

// stagePackage 不修改服务或数据；完整资源校验通过后，调用方才允许停机切换。
func (m *Manager) stagePackage(artifact Package) error {
	if err := m.stageRuntime(artifact); err != nil {
		return err
	}
	_, err := m.Bundle.Install(m.packageDir(artifact))
	return err
}

// 维护命令也从运行账号可访问的程序目录执行，不依赖下载文件所在目录的权限。
func (m *Manager) stageRuntime(artifact Package) error {
	for _, path := range []string{m.Paths.Program, filepath.Join(m.Paths.Program, "versions"), m.packageDir(artifact)} {
		if err := controlledDirectory(path, 0755, os.Geteuid(), os.Getegid()); err != nil {
			return err
		}
	}
	return copyProgram(m.Executable, m.binary(artifact), artifact)
}

func (m *Manager) checkEntrypoints(record *Record) error {
	if data, err := readAdminFile(m.Paths.Unit, 16384); err == nil {
		if record == nil {
			return conflict(m.Paths.Unit, "已有服务文件，但缺少对应的安装记录")
		}
		if record.ServiceMode == ServiceManual {
			return conflict(m.Paths.Unit, "手动安装不能接管或覆盖已有 systemd 服务文件")
		}
		if !strings.HasPrefix(string(data), unitMarker) {
			return conflict(m.Paths.Unit, "已有服务文件缺少安装器标记，不能确认归属")
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if _, err := os.Lstat(m.Paths.Link); err == nil {
		if record == nil {
			return conflict(m.Paths.Link, "已有命令入口，但缺少对应的安装记录")
		}
		link, err := os.Readlink(m.Paths.Link)
		if err != nil {
			return conflict(m.Paths.Link, "命令入口不是可读取的软链接")
		}
		if (record.Active == nil || link != m.binary(*record.Active)) && (record.Pending == nil || link != m.binary(*record.Pending)) {
			return conflict(m.Paths.Link, "命令入口未指向安装记录中的活动版本或待恢复版本")
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

func (m *Manager) writeLink(binary string, record *Record) error {
	if err := m.checkEntrypoints(record); err != nil {
		return err
	}
	file, err := os.CreateTemp(filepath.Dir(m.Paths.Link), ".monkeyai-runtime-")
	if err != nil {
		return err
	}
	name := file.Name()
	file.Close()
	os.Remove(name)
	defer os.Remove(name)
	if err := os.Symlink(binary, name); err != nil {
		return err
	}
	if err := os.Rename(name, m.Paths.Link); err != nil {
		return err
	}
	return syncDirectory(filepath.Dir(m.Paths.Link))
}

// preparePending 必须在安装锁与运行维护锁内调用。先保留可识别的入口，再替换检查点。
func (m *Manager) preparePending(record *Record, artifact Package) error {
	if record.Pending != nil && *record.Pending == artifact {
		return nil
	}
	if err := m.checkEntrypoints(record); err != nil {
		return err
	}
	if record.Pending != nil {
		link, err := os.Readlink(m.Paths.Link)
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		if err == nil && link == m.binary(*record.Pending) {
			if record.Active != nil && !record.Removed {
				if err := m.writeLink(m.binary(*record.Active), record); err != nil {
					return err
				}
			} else {
				// 首次安装没有已确认版本，入口暂时缺失比指向无记录的版本更容易恢复。
				if err := os.Remove(m.Paths.Link); err != nil {
					return err
				}
				if err := syncDirectory(filepath.Dir(m.Paths.Link)); err != nil {
					return err
				}
			}
		}
	}
	record.Pending = &artifact
	return m.saveRecord(record)
}
