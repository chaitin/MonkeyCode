//go:build !windows

// [INPUT]: 依赖隔离安装目录、日常用户身份与真实 POSIX shell。
// [OUTPUT]: 验证 HOME、任意工具变量、秘密文件权限及登录命令参数不被解释。
// [POS]: 服务环境回归；不执行宿主用户的 profile。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package deployment

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestUserEnvironmentAndUnit(t *testing.T) {
	m, system := deploymentFixture(t)
	if err := m.Setup(context.Background(), Options{InstallOnly: true, RunAs: system.account.Name}); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(m.Paths.Config, "environment.json")
	if err := os.WriteFile(path, []byte(`{"JAVA_HOME":"/opt/jdk","CUSTOM_WORK_ENV":"spaces ' $HOME %h ","https_proxy":"http://localhost:8888"}`), 0600); err != nil {
		t.Fatal(err)
	}
	env, err := m.environment(system.account, false)
	if err != nil || env["HOME"] != system.account.Home || env["USER"] != system.account.Name || env["LOGNAME"] != system.account.Name || env["SHELL"] != system.account.Shell || env["JAVA_HOME"] != "/opt/jdk" || env["https_proxy"] == "" || env["XDG_CACHE_HOME"] != "" {
		t.Fatal("user environment lost", env, err)
	}
	if err := m.writeUnit(system.account, m.Executable, env); err != nil {
		t.Fatal(err)
	}
	unit, _ := os.ReadFile(m.Paths.Unit)
	if !strings.Contains(string(unit), "User=developer\n") || !strings.Contains(string(unit), "WorkingDirectory="+system.account.Home+"\n") || !strings.Contains(string(unit), `"/bin/bash" -l -c `) {
		t.Fatal("unit does not run under the real user and login shell", string(unit))
	}
	for file, mode := range map[string]os.FileMode{m.Paths.Unit: 0644, filepath.Join(m.Paths.Config, "service.env"): 0600} {
		info, err := os.Stat(file)
		if err != nil || info.Mode().Perm() != mode {
			t.Fatal("wrong service file permissions", file, err)
		}
	}
	for _, value := range []string{`{"HOME":"/root"}`, `{"USER":"root"}`, `{"SHELL":"/bin/sh"}`, `{"MONKEYAI_DATA_KEY":"secret"}`, `{"OHMYAGENT_CONFIG_DIR":"/tmp/wrong"}`, `{"PATH":""}`, `{"BAD-NAME":"x"}`, `{"JAVA_HOME":"a\nb"}`} {
		if err := os.WriteFile(path, []byte(value), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := m.environment(system.account, false); err == nil {
			t.Fatal("accepted identity change or invalid environment", value)
		}
	}
}

func TestLoginCommandPreservesArguments(t *testing.T) {
	values := []string{"space here", "quote'\"", "$(exit 99)", "`exit 98`", "$HOME", "%h", "中文"}
	command := loginCommand("/usr/bin/printf", append([]string{"%s\n"}, values...))
	output, err := exec.Command("/bin/sh", "-c", command).CombinedOutput()
	if err != nil || string(output) != strings.Join(values, "\n")+"\n" {
		t.Fatal("shell interpreted arguments", string(output), err)
	}
	if value := quoteUnit(command); strings.Contains(value, " $HOME") || !strings.Contains(value, "$$HOME") || !strings.Contains(value, "%%h") {
		t.Fatal("systemd can expand the shell command", value)
	}
}
