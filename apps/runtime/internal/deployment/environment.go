// [INPUT]: 依赖选定用户的 HOME、shell、私有环境配置及 systemd 格式。
// [OUTPUT]: 生成登录环境与共用 shell 参数；csh 使用登录 argv0 和原始参数，systemd 保留同一调用语义。
// [POS]: 授权和服务使用安装记录中的账号与登录环境；首次直接以 root 安装时使用 root 的 profile。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package deployment

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

var safeUser = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_.-]{0,63}\$?$`)
var environmentName = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)

const commandEventMarker = "MONKEYAI_RUNTIME_COMMAND_V1"

func validAccount(account Account) bool {
	validIDs := account.UID > 0 && account.GID > 0
	if account.Name == "root" {
		validIDs = account.UID == 0 && account.GID >= 0
	}
	return safeUser.MatchString(account.Name) && validIDs &&
		filepath.IsAbs(account.Home) && !strings.ContainsAny(account.Home, "\x00\r\n") &&
		filepath.IsAbs(account.Shell) && !strings.ContainsAny(account.Shell, "\x00\r\n") &&
		filepath.Base(account.Shell) != "nologin" && filepath.Base(account.Shell) != "false"
}

func (m *Manager) environment(account Account, create bool) (map[string]string, error) {
	env := map[string]string{"HOME": account.Home, "USER": account.Name, "LOGNAME": account.Name, "SHELL": account.Shell, "PATH": "/usr/local/bin:/usr/bin:/bin", "LANG": "C.UTF-8"}
	path := filepath.Join(m.Paths.Config, "environment.json")
	data, err := readAdminFile(path, 32768)
	if errors.Is(err, os.ErrNotExist) {
		if create {
			if err := store.WriteDurable(path, []byte("{}\n")); err != nil {
				return nil, err
			}
		}
		return env, nil
	}
	if err != nil {
		return nil, err
	}
	var overrides map[string]string
	if json.Unmarshal(data, &overrides) != nil || len(overrides) > 128 {
		return nil, errors.New("invalid_service_environment")
	}
	for key, value := range overrides {
		// 身份字段来自系统用户库；其余合法变量允许配置，不局限于代理白名单。
		if !environmentName.MatchString(key) || key == "HOME" || key == "USER" || key == "LOGNAME" || key == "SHELL" || strings.HasPrefix(key, "MONKEYAI_") || strings.HasPrefix(key, "OHMYAGENT_") || len(value) > 8192 || strings.ContainsAny(value, "\x00\r\n") {
			return nil, errors.New("invalid_service_environment")
		}
		env[key] = value
	}
	if env["PATH"] == "" {
		return nil, errors.New("invalid_service_environment")
	}
	return env, nil
}

// 参数先按 shell 字面量编码，再交给 systemd 编码；禁止参数触发变量或命令展开。
func shellQuote(value string) string { return "'" + strings.ReplaceAll(value, "'", "'\\''") + "'" }

func loginCommand(binary string, args []string) string {
	command := "exec " + shellQuote(binary)
	for _, arg := range args {
		command += " " + shellQuote(arg)
	}
	return command
}

// CLI 与 systemd 共用完整 argv；csh 不接受 -l -c，也不能使用 POSIX 字面量转义。
func loginShellArgs(shell, binary string, args []string, withMarker bool) []string {
	prefix := ""
	if withMarker {
		prefix = "printf '\\n%s\\n' " + shellQuote(commandEventMarker) + "; "
	}
	switch name := filepath.Base(shell); name {
	case "csh", "tcsh":
		values := append([]string{binary}, args...)
		command := prefix + "exec"
		for index, value := range values {
			// :q 阻止值参与历史、命令或通配符展开；空参数必须单独保留。
			if value == "" {
				command += ` ""`
			} else {
				command += " $argv[" + strconv.Itoa(index+1) + "]:q"
			}
		}
		return append([]string{"-" + name, "-c", command}, values...)
	default:
		return []string{shell, "-l", "-c", prefix + loginCommand(binary, args)}
	}
}

func quoteUnit(value string) string {
	return strconv.Quote(strings.NewReplacer("%", "%%", "$", "$$").Replace(value))
}

// WorkingDirectory 和 EnvironmentFile 接受路径原文，不使用 ExecStart 的参数引号。
func (m *Manager) unit(account Account, binary string) []byte {
	argv := loginShellArgs(account.Shell, binary, []string{"serve", "--state-dir", m.Paths.State}, false)
	for index := range argv {
		argv[index] = quoteUnit(argv[index])
	}
	// @ 让 systemd 显式传入 argv[0]，不把 csh 的登录标记当作执行文件。
	command := "@" + quoteUnit(account.Shell) + " " + strings.Join(argv, " ")
	return []byte(unitMarker + "[Unit]\nDescription=MonkeyAI runtime\nAfter=network-online.target\nWants=network-online.target\nStartLimitIntervalSec=60\nStartLimitBurst=5\n\n[Service]\nType=simple\nUser=" + account.Name + "\nGroup=" + strconv.Itoa(account.GID) + "\nWorkingDirectory=" + strings.ReplaceAll(account.Home, "%", "%%") + "\nEnvironmentFile=" + strings.ReplaceAll(filepath.Join(m.Paths.Config, "service.env"), "%", "%%") + "\nExecStart=" + command + "\nStandardInput=null\nStandardOutput=journal\nStandardError=journal\nSyslogIdentifier=monkeyai-runtime\nUMask=0077\nRestart=on-failure\nRestartSec=5\nKillMode=mixed\nTimeoutStopSec=15\n\n[Install]\nWantedBy=multi-user.target\n")
}

func (m *Manager) unitMatches(account Account, binary string) bool {
	data, err := readAdminFile(m.Paths.Unit, 16384)
	return err == nil && bytes.Equal(data, m.unit(account, binary))
}

func (m *Manager) writeUnit(account Account, binary string, environment map[string]string) error {
	keys := make([]string, 0, len(environment))
	for key := range environment {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	var data strings.Builder
	for _, key := range keys {
		data.WriteString(key + "=" + strconv.Quote(environment[key]) + "\n")
	}
	if err := store.WriteDurable(filepath.Join(m.Paths.Config, "service.env"), []byte(data.String())); err != nil {
		return err
	}
	if err := store.WriteDurable(m.Paths.Unit, m.unit(account, binary)); err != nil {
		return err
	}
	// unit 只包含路径和运行身份；含环境值的 service.env 保持 0600。
	return os.Chmod(m.Paths.Unit, 0644)
}
