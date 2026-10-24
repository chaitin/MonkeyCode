//go:build !windows

// [INPUT]: 依赖隔离安装目录、日常用户身份及真实 POSIX/csh shell。
// [OUTPUT]: 验证环境、文件权限、登录 profile 与参数原样交付；csh 字符不触发历史或命令展开。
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
	if !strings.Contains(string(unit), "User=developer\n") || !strings.Contains(string(unit), "WorkingDirectory="+system.account.Home+"\n") || !strings.Contains(string(unit), `ExecStart=@"/bin/bash" "/bin/bash" "-l" "-c" `) {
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

func TestCshLoginPreservesArgumentsAndEnvironment(t *testing.T) {
	for _, name := range []string{"tcsh", "csh-alias"} {
		t.Run(name, func(t *testing.T) {
			shell, err := exec.LookPath("tcsh")
			if err != nil {
				t.Skip("shell is required by the isolated Linux installation suite")
			}
			home := t.TempDir()
			if name == "csh-alias" {
				alias := filepath.Join(home, "csh")
				if err := os.Symlink(shell, alias); err != nil {
					t.Fatal(err)
				}
				shell = alias
			}
			if err := os.WriteFile(filepath.Join(home, ".login"), []byte("setenv LOGIN_SHELL_TEST_VALUE from_login_profile\n"), 0600); err != nil {
				t.Fatal(err)
			}
			binary := filepath.Join(home, "probe ! ' quoted")
			if err := os.WriteFile(binary, []byte("#!/bin/sh\nprintf '%s\\0' \"$LOGIN_SHELL_TEST_VALUE\" \"$@\"\n"), 0700); err != nil {
				t.Fatal(err)
			}
			values := []string{"", "space here", "quote'\"", "!not_a_history_event", "$(exit 99)", "`exit 98`", "$HOME", "%h", "back\\slash", "line\nbreak", "*?[abc]", "中文", "; exit 97"}
			for _, withMarker := range []bool{false, true} {
				argv := loginShellArgs(shell, binary, values, withMarker)
				cmd := exec.Command(shell, argv[1:]...)
				cmd.Args[0] = argv[0]
				cmd.Dir = home
				cmd.Env = []string{"HOME=" + home, "PATH=/usr/bin:/bin", "SHELL=" + shell}
				output, err := cmd.CombinedOutput()
				want := strings.Join(append([]string{"from_login_profile"}, values...), "\x00") + "\x00"
				if withMarker {
					want = "\n" + commandEventMarker + "\n" + want
				}
				if err != nil || string(output) != want {
					t.Fatalf("login environment or arguments changed (marker=%t): %q, %v", withMarker, output, err)
				}
			}
		})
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
