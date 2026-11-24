//go:build linux

// [INPUT]: 依赖 sudo 调用者、getent 的系统用户记录及 id 的附加组查询。
// [OUTPUT]: 首装选择指定账号、sudo 调用者或直接登录的 root；sudo 信息残缺时拒绝推断，复核系统 UID、记录归属及登录 shell。
// [POS]: Linux 运行身份边界；不创建、删除账号，也不迁移已有数据。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package deployment

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

func (*linuxSystem) Account(ctx context.Context, requested string, expected *Account) (Account, error) {
	caller, callerUID := installationCaller()
	name, err := runUser(requested, expected, caller, callerUID)
	if err != nil {
		return Account{}, err
	}
	data, err := userDatabase(ctx, "/usr/bin/getent", "passwd", name)
	if err != nil {
		return Account{}, errors.New("service_account_unavailable")
	}
	account, err := parseAccount(data)
	if err != nil || account.Name != name {
		return Account{}, errors.New("service_account_unavailable")
	}
	if requested == "" && expected == nil && strconv.Itoa(account.UID) != callerUID {
		return Account{}, errors.New("service_account_conflict")
	}
	if expected != nil && account != *expected {
		return Account{}, errors.New("service_account_conflict")
	}
	if info, err := os.Stat(account.Home); err != nil || !info.IsDir() {
		return Account{}, errors.New("service_home_unavailable")
	}
	if err := checkLoginShell(account.Shell); err != nil {
		return Account{}, err
	}
	return account, nil
}

// BSD csh 仅在无命令参数时进入登录模式；标准 csh 别名必须指向 tcsh。
// 只检查文件身份，不以安装管理员身份执行用户指定的 shell。
func checkLoginShell(shell string) error {
	info, err := os.Stat(shell)
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0111 == 0 {
		return errors.New("service_shell_unavailable")
	}
	resolved, err := filepath.EvalSymlinks(shell)
	if err != nil {
		return errors.New("service_shell_unavailable")
	}
	name := filepath.Base(resolved)
	if name == "bsd-csh" || name == "csh" || filepath.Base(shell) == "csh" {
		if name == "tcsh" {
			return nil
		}
		if tcsh, err := os.Stat(filepath.Join(filepath.Dir(resolved), "tcsh")); err == nil && os.SameFile(info, tcsh) {
			return nil
		}
		return errors.New("service_shell_unsupported")
	}
	return nil
}

// 安装入口已校验有效 UID 为 0。只有完全没有 sudo 标记时才采用直接登录的身份。
func installationCaller() (string, string) {
	name, hasName := os.LookupEnv("SUDO_USER")
	uid, hasUID := os.LookupEnv("SUDO_UID")
	_, hasGID := os.LookupEnv("SUDO_GID")
	_, hasCommand := os.LookupEnv("SUDO_COMMAND")
	if hasName || hasUID || hasGID || hasCommand {
		return name, uid
	}
	return "root", "0"
}

// 已安装时继续使用记录中的账号；sudo 的调用者不能隐式更换任务归属。
func runUser(requested string, expected *Account, caller, callerUID string) (string, error) {
	if expected != nil {
		if requested != "" && requested != expected.Name {
			return "", errors.New("service_account_conflict")
		}
		requested = expected.Name
	} else if requested == "" {
		uid, err := strconv.ParseUint(callerUID, 10, 32)
		if err != nil || caller == "" || (uid == 0) != (caller == "root") {
			return "", errors.New("installation_run_user_required")
		}
		requested = caller
	}
	if !safeUser.MatchString(requested) {
		return "", errors.New("installation_run_user_required")
	}
	return requested, nil
}

func parseAccount(data string) (Account, error) {
	fields := strings.Split(strings.TrimSuffix(data, "\n"), ":")
	if len(fields) != 7 {
		return Account{}, errors.New("invalid_service_account")
	}
	uid, uidErr := strconv.ParseUint(fields[2], 10, 32)
	gid, gidErr := strconv.ParseUint(fields[3], 10, 32)
	account := Account{Name: fields[0], UID: int(uid), GID: int(gid), Home: fields[5], Shell: fields[6]}
	if uidErr != nil || gidErr != nil || !validAccount(account) {
		return Account{}, errors.New("invalid_service_account")
	}
	return account, nil
}

func userDatabase(ctx context.Context, path string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	command := exec.CommandContext(ctx, path, args...)
	command.Env = []string{"PATH=/usr/sbin:/usr/bin:/sbin:/bin", "LANG=C"}
	data, err := command.Output()
	return string(data), err
}

func accountGroups(ctx context.Context, name string) ([]uint32, error) {
	data, err := userDatabase(ctx, "/usr/bin/id", "-G", "--", name)
	if err != nil {
		return nil, errors.New("service_groups_unavailable")
	}
	var groups []uint32
	for _, field := range strings.Fields(data) {
		id, err := strconv.ParseUint(field, 10, 32)
		if err != nil {
			return nil, errors.New("service_groups_unavailable")
		}
		groups = append(groups, uint32(id))
	}
	if len(groups) == 0 {
		return nil, errors.New("service_groups_unavailable")
	}
	return groups, nil
}
