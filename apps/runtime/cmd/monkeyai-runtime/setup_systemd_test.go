//go:build linux

// [INPUT]: 依赖显式测试安装程序和登录 shell、隔离 Linux systemd 环境及授权/中转替身。
// [OUTPUT]: 验证 root 安装和引擎任务、普通用户的 bash/tcsh 安装生命周期及 BSD csh 拒绝路径。ARM64 仿真只在强杀恢复时跳过设备上线时限检查。
// [POS]: 系统安装的原生验收；仅由专用容器脚本显式开启，不修改日常测试机器。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/bundledengine"
	"github.com/chaitin/MonkeyAI/runtime/internal/deployment"
	"github.com/chaitin/MonkeyAI/runtime/internal/distribution"
	"github.com/chaitin/MonkeyAI/runtime/internal/filelock"
	"github.com/chaitin/MonkeyAI/runtime/internal/installation"
)

func TestStandaloneSystemdInstallation(t *testing.T) {
	installer := os.Getenv("MONKEYAI_TEST_SYSTEMD_INSTALLER")
	if installer == "" || os.Getenv("MONKEYAI_TEST_SYSTEMD") != "isolated-container" {
		t.Skip("requires the isolated systemd installation harness")
	}
	if os.Geteuid() != 0 {
		t.Fatal("test container must run as root")
	}
	shell := os.Getenv("MONKEYAI_TEST_SYSTEMD_SHELL")
	profile, contents := ".bash_profile", "printf 'profile welcome without newline'\nexport WORKSPACE_TEST_ENV=from_login_profile\nexport PATH=\"$HOME/toolbin:$PATH\"\nprintf '%s' \"$(id -u)\" > \"$HOME/profile-uid\"\n"
	switch shell {
	case "/bin/bash":
	case "/bin/tcsh":
		profile, contents = ".login", "printf 'profile welcome without newline'\nsetenv WORKSPACE_TEST_ENV from_login_profile\nsetenv PATH \"${HOME}/toolbin:${PATH}\"\nprintf '%s' \"`id -u`\" >! \"$HOME/profile-uid\"\n"
	default:
		t.Fatalf("unsupported test login shell %q", shell)
	}
	t.Logf("installation lifecycle with default shell %s", shell)
	if _, err := os.Stat("/etc/monkeyai-runtime/install.json"); !os.IsNotExist(err) {
		t.Fatal("refusing to modify a pre-existing installation")
	}
	f := newStandaloneFixture(t)
	run := func(name string, args ...string) []byte {
		t.Helper()
		command := exec.CommandContext(t.Context(), name, args...)
		output, err := command.CombinedOutput()
		if err != nil {
			logs, _ := exec.Command("journalctl", "-u", "monkeyai-runtime", "--no-pager", "-n", "40").CombinedOutput()
			status, _ := exec.Command("systemctl", "status", "monkeyai-runtime", "--no-pager", "--full").CombinedOutput()
			t.Fatalf("%s %v: %v\n%s\n%s\n%s", name, args, err, output, logs, status)
		}
		return output
	}
	defer func() { _ = exec.Command("systemctl", "stop", "monkeyai-runtime").Run() }()
	if shell == "/bin/bash" && !t.Run("root-login", func(t *testing.T) {
		verifyDirectRootInstallation(t, installer, deployment.ServiceSystemd)
	}) {
		t.FailNow()
	}
	// 普通开发账号及附加组由测试环境准备，产品安装器不创建账号。
	run("/usr/sbin/groupadd", "--gid", "1551", "workspace-access")
	run("/usr/sbin/useradd", "--create-home", "--user-group", "--uid", "1550", "--groups", "workspace-access", "--shell", shell, "developer")
	const home = "/home/developer"
	writeUserFile := func(name, data string, mode os.FileMode) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(home, name), []byte(data), mode); err != nil {
			t.Fatal(err)
		}
		if err := os.Chown(filepath.Join(home, name), 1550, 1550); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Mkdir(filepath.Join(home, "toolbin"), 0755); err != nil {
		t.Fatal(err)
	}
	writeUserFile(profile, contents, 0644)
	writeUserFile("toolbin/user-env-check", "#!/bin/sh\n[ \"$HOME\" = /home/developer ] && [ \"$WORKSPACE_TEST_ENV\" = from_login_profile ] && [ -z \"$ROOT_ONLY_TEST_ENV\" ] && [ \"$(cat /home/developer/group-only)\" = group-ready ] || exit 1\nprintf '{\"event\":\"done\"}\\n'\n", 0755)
	if err := os.WriteFile(filepath.Join(home, "group-only"), []byte("group-ready"), 0640); err != nil {
		t.Fatal(err)
	}
	if err := os.Chown(filepath.Join(home, "group-only"), 0, 1551); err != nil {
		t.Fatal(err)
	}
	t.Setenv("SUDO_USER", "")
	t.Setenv("SUDO_UID", "")
	t.Setenv("ROOT_ONLY_TEST_ENV", "must-not-inherit")
	// BSD csh 的 -c 不加载 .login，必须在创建安装状态前明确拒绝。
	bsdShell, err := filepath.EvalSymlinks("/bin/csh")
	if err != nil || filepath.Base(bsdShell) != "bsd-csh" {
		t.Fatal("test image must resolve /bin/csh to BSD csh", bsdShell, err)
	}
	run("/usr/sbin/useradd", "--create-home", "--user-group", "--uid", "1552", "--shell", "/bin/csh", "bsd-shell-test")
	if output, err := exec.Command(installer, "setup", "--install-only", "--run-as", "bsd-shell-test", "--json").CombinedOutput(); err == nil || !bytes.Contains(output, []byte(`"reason":"service_shell_unsupported"`)) {
		t.Fatal("BSD csh installation did not report its unsupported shell", string(output), err)
	}
	for _, path := range []string{"/etc/monkeyai-runtime/install.json", "/var/lib/monkeyai-runtime", "/etc/systemd/system/monkeyai-runtime.service"} {
		if _, err := os.Lstat(path); !os.IsNotExist(err) {
			t.Fatal("rejected shell left installation state", path, err)
		}
	}
	// 首次安装默认选择 sudo 的实际调用者。
	t.Setenv("SUDO_USER", "developer")
	t.Setenv("SUDO_UID", "1550")
	// 首次授权被拒绝时仍可彻底卸载，无须先成功启动一次服务。
	f.beforeHTTP = func(w http.ResponseWriter, r *http.Request) bool {
		if r.URL.Path != "/oauth/token" {
			return false
		}
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"error":"access_denied"}`))
		return true
	}
	if output, err := exec.Command(installer, "setup", "--server", f.http.URL, "--json").CombinedOutput(); err == nil || !bytes.Contains(output, []byte("access_denied")) {
		t.Fatal("expected first authorization failure", string(output), err)
	}
	run(installer, "uninstall", "--purge", "--yes", "--json")
	f.beforeHTTP = nil
	maintenance, err := filelock.TryLock(installation.MaintenanceLockPath("/var/lib/monkeyai-runtime"))
	if err != nil {
		t.Fatal(err)
	}
	defer maintenance.Release()
	maintenanceManager := deployment.New(nil, installer, nil)
	serviceAccount := deployment.Account{Name: "developer", UID: 1550, GID: 1550, Home: home, Shell: shell}
	_, blocked := maintenanceManager.System.Run(t.Context(), serviceAccount, installer, []string{"login", "--device-code", "--state-dir", "/var/lib/monkeyai-runtime", "--server", f.http.URL}, map[string]string{"HOME": home, "USER": "developer", "LOGNAME": "developer", "SHELL": shell, "PATH": "/usr/bin:/bin"}, nil)
	if !errors.Is(blocked, deployment.ErrBusy) {
		t.Fatal("login entered during maintenance", blocked)
	}
	if _, err := os.Stat("/var/lib/monkeyai-runtime"); !os.IsNotExist(err) {
		t.Fatal("blocked login recreated removed state", err)
	}
	maintenance.Release()
	run(installer, "setup", "--install-only", "--json")
	if _, err := os.Stat("/var/lib/monkeyai-runtime/installation.key"); !os.IsNotExist(err) {
		t.Fatal("preinstall generated a machine identity")
	}
	if err := os.WriteFile("/etc/monkeyai-runtime/environment.json", []byte(`{"WORKSPACE_CONFIG_ENV":"from_service_config"}`), 0600); err != nil {
		t.Fatal(err)
	}
	args := []string{"setup", "--run-as", "developer", "--server", f.http.URL, "--server-id", f.serverID, "--user", f.userID, "--name", "Linux systemd test", "--json"}
	output := run(installer, args...)
	if !bytes.Contains(output, []byte(`"online":true`)) {
		t.Fatalf("installation did not become online: %s", output)
	}
	if status := run("/usr/local/bin/monkeyai-runtime", "status"); !bytes.Contains(status, []byte(`"phase":"online"`)) {
		t.Fatalf("installed status did not locate its service: %s", status)
	}
	readRecord := func() deployment.Record {
		t.Helper()
		data, err := os.ReadFile("/etc/monkeyai-runtime/install.json")
		var record deployment.Record
		if err != nil || json.Unmarshal(data, &record) != nil || record.Account.UID <= 0 || record.Account.GID <= 0 || record.Active == nil {
			t.Fatal("invalid installation record", err)
		}
		return record
	}
	record := readRecord()
	if record.Account.Name != "developer" || record.Account.UID != 1550 || record.Account.Home != home || record.Account.Shell != shell {
		t.Fatal("did not install under the selected user", record.Account)
	}
	if _, err := exec.Command("getent", "passwd", "monkeyai-runtime").Output(); err == nil {
		t.Fatal("installer created an unnecessary service account")
	}
	// 授权子进程和 systemd 服务必须保留相同的附加组、HOME 和登录环境。
	manager := deployment.New(nil, installer, nil)
	env := map[string]string{"HOME": home, "USER": "developer", "LOGNAME": "developer", "SHELL": shell, "PATH": "/usr/bin:/bin"}
	if _, err := manager.System.Run(t.Context(), record.Account, "user-env-check", []string{"login"}, env, nil); err != nil {
		t.Fatal("login command lost user tools or supplementary groups", err)
	}
	root := "/var/lib/monkeyai-runtime"
	key, err := os.ReadFile(filepath.Join(root, "installation.key"))
	if err != nil {
		t.Fatal(err)
	}
	installed, err := filepath.EvalSymlinks("/usr/local/bin/monkeyai-runtime")
	if err != nil {
		t.Fatal(err)
	}
	engine := filepath.Join(filepath.Dir(installed), "ohmyagent")
	if output := run(engine, "--version"); !bytes.Contains(output, []byte("8dd39402")) {
		t.Logf("engine version: %s", output)
	}
	t.Setenv("MONKEYAI_STANDALONE_ENGINE_BIN", engine)
	f.mu.Lock()
	machine := f.machine
	f.mu.Unlock()
	f.waitDeviceStatus(t, machine, "online")
	session := f.readRemoteSession(t, machine, "")
	if session == "" {
		t.Fatal("real engine did not create a session")
	}
	output = run(installer, args...)
	if bytes.Contains(output, []byte(`"event":"authorize"`)) || !bytes.Contains(output, []byte(`"online":true`)) {
		t.Fatal("repeated setup reauthorized", string(output))
	}
	pid := strings.TrimSpace(string(run("systemctl", "show", "-p", "MainPID", "--value", "monkeyai-runtime")))
	status := string(run("cat", "/proc/"+pid+"/status"))
	if !strings.Contains(status, "Uid:\t1550\t") || !strings.Contains(status, "1551") {
		t.Fatal("runtime lost the selected user or supplementary groups")
	}
	assertEnvironment := func(pid string) {
		t.Helper()
		data, err := os.ReadFile("/proc/" + pid + "/environ")
		values := map[string]string{}
		for _, entry := range strings.Split(string(data), "\x00") {
			name, value, _ := strings.Cut(entry, "=")
			values[name] = value
		}
		if err != nil || values["HOME"] != home || values["SHELL"] != shell || values["WORKSPACE_TEST_ENV"] != "from_login_profile" || values["WORKSPACE_CONFIG_ENV"] != "from_service_config" || !strings.HasPrefix(values["PATH"], home+"/toolbin:") || values["ROOT_ONLY_TEST_ENV"] != "" {
			t.Fatalf("user environment pid=%s err=%v HOME=%q SHELL=%q profile=%q config=%q PATH=%q rootOnly=%t", pid, err, values["HOME"], values["SHELL"], values["WORKSPACE_TEST_ENV"], values["WORKSPACE_CONFIG_ENV"], values["PATH"], values["ROOT_ONLY_TEST_ENV"] != "")
		}
	}
	assertEnvironment(pid)
	assertEnvironment(engineChildPID(t, pid))
	if profileUID, _ := os.ReadFile(filepath.Join(home, "profile-uid")); string(profileUID) != strconv.Itoa(record.Account.UID) {
		t.Fatal("profile executed under the wrong identity", string(profileUID))
	}
	// 已安装后由 root 运维也不改变运行账号，不再依赖 sudo 会话。
	t.Setenv("SUDO_USER", "")
	t.Setenv("SUDO_UID", "")
	busy := exec.Command(installer, "setup", "--server", f.http.URL, "--reauthorize", "--json")
	if data, err := busy.CombinedOutput(); err == nil || !bytes.Contains(data, []byte("installation_busy")) {
		t.Fatal("reauthorization did not require stop", string(data), err)
	}
	run("systemctl", "stop", "monkeyai-runtime")
	f.waitDeviceStatus(t, machine, "offline")
	restartBudget := 5 * time.Second
	emulated := os.Getenv("MONKEYAI_TEST_EMULATED") == "1"
	if emulated {
		restartBudget = 30 * time.Second
	}
	started := time.Now()
	run("systemctl", "start", "monkeyai-runtime")
	func() {
		defer func() {
			t.Logf("systemd restart to online: elapsed=%s readiness_budget=%s", time.Since(started), restartBudget)
			if t.Failed() {
				status, _ := exec.Command("systemctl", "show", "monkeyai-runtime", "-p", "ActiveState,SubState,Result,MainPID,NRestarts,ExecMainStatus").CombinedOutput()
				logs, _ := exec.Command("journalctl", "-b", "-u", "monkeyai-runtime", "--no-pager", "-n", "40", "-o", "short-monotonic").CombinedOutput()
				t.Logf("service status:\n%s\nservice journal:\n%s", status, logs)
			}
		}()
		f.waitDeviceStatusWithin(t, machine, "online", restartBudget)
	}()
	assertEnvironment(strings.TrimSpace(string(run("systemctl", "show", "-p", "MainPID", "--value", "monkeyai-runtime"))))
	_ = f.readRemoteSession(t, machine, session)
	if after, _ := os.ReadFile(filepath.Join(root, "installation.key")); !bytes.Equal(key, after) {
		t.Fatal("restart changed identity")
	}
	// 同版本的测试构建也按摘要区分。附加 ELF 不执行的数据得到另一个完整安装包。
	upgradeFile := "/root/runtime-upgrade-test"
	program, err := os.ReadFile(installer)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(upgradeFile, append(program, []byte("\nupgrade-test-build\n")...), 0755); err != nil {
		t.Fatal(err)
	}
	var info bundledengine.Info
	if err := json.Unmarshal(run(upgradeFile, "bundle-info"), &info); err != nil {
		t.Fatal(err)
	}
	metadata := distribution.Candidate{Version: info.Version, RuntimeRevision: info.RuntimeRevision, EngineRevision: info.EngineRevision}
	if err := verifyUpgradeProgram(t.Context(), upgradeFile, metadata); err != nil {
		t.Fatal("valid candidate rejected", err)
	}
	metadata.Version = "0.0.0"
	if err := verifyUpgradeProgram(t.Context(), upgradeFile, metadata); err == nil {
		t.Fatal("mismatched release version accepted")
	}
	beforeUpgrade := strings.TrimSpace(string(run("systemctl", "show", "-p", "MainPID", "--value", "monkeyai-runtime")))
	// 旧测试记录缺少账号字段时，真实 CLI 应指出文件，且不能停止健康服务。
	t.Run("upgrade-record-diagnostic", func(t *testing.T) {
		path := "/etc/monkeyai-runtime/install.json"
		original, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		defer func() {
			if err := os.WriteFile(path, original, 0600); err != nil {
				t.Fatal(err)
			}
		}()
		legacy := record
		legacy.Account.Name, legacy.Account.Home, legacy.Account.Shell = "", "", ""
		data, _ := json.Marshal(legacy)
		if err := os.WriteFile(path, data, 0600); err != nil {
			t.Fatal(err)
		}
		for _, jsonMode := range []bool{true, false} {
			args := []string{"upgrade"}
			if jsonMode {
				args = append(args, "--json")
			}
			command := exec.Command(upgradeFile, args...)
			data, err := command.CombinedOutput()
			if err == nil || command.ProcessState.ExitCode() != 4 || !bytes.Contains(data, []byte(path)) || !bytes.Contains(data, []byte("缺少运行账号信息")) {
				t.Fatal("missing actionable conflict diagnostic", string(data), err)
			}
			if jsonMode {
				var event deployment.Event
				if err := json.Unmarshal(data, &event); err != nil || event["reason"] != "installation_target_conflict" || event["path"] != path {
					t.Fatal("lost structured error contract", string(data), err)
				}
			}
			if pid := strings.TrimSpace(string(run("systemctl", "show", "-p", "MainPID", "--value", "monkeyai-runtime"))); pid != beforeUpgrade {
				t.Fatal("conflict stopped running service")
			}
		}
	})
	output = run(upgradeFile, "upgrade", "--json")
	if !bytes.Contains(output, []byte(`"event":"upgraded"`)) || bytes.Contains(output, []byte(`"event":"authorize"`)) || !bytes.Contains(output, []byte(`"online":true`)) {
		t.Fatal("upgrade did not resume without authorization", string(output))
	}
	afterUpgrade := strings.TrimSpace(string(run("systemctl", "show", "-p", "MainPID", "--value", "monkeyai-runtime")))
	if afterUpgrade == beforeUpgrade {
		t.Fatal("upgrade did not restart the managed process")
	}
	updated := readRecord()
	if updated.Account != record.Account || updated.Target != record.Target || updated.Active.SHA256 == record.Active.SHA256 || updated.Pending != nil || updated.RestartAfterUpgrade {
		t.Fatal("invalid upgraded installation", updated)
	}
	if after, _ := os.ReadFile(filepath.Join(root, "installation.key")); !bytes.Equal(key, after) {
		t.Fatal("upgrade changed identity")
	}
	assertEnvironment(afterUpgrade)
	_ = f.readRemoteSession(t, machine, session)
	if output := run(upgradeFile, "upgrade", "--json"); !bytes.Contains(output, []byte(`"event":"up_to_date"`)) {
		t.Fatal("repeated package not idempotent", string(output))
	}
	if pid := strings.TrimSpace(string(run("systemctl", "show", "-p", "MainPID", "--value", "monkeyai-runtime"))); pid != afterUpgrade {
		t.Fatal("same package caused another restart")
	}
	if info.Updates == nil || info.Updates.Base == "" || len(info.Updates.Keys) == 0 {
		command := exec.Command("/usr/local/bin/monkeyai-runtime", "upgrade", "--json")
		if output, err := command.CombinedOutput(); err == nil || !bytes.Contains(output, []byte("runtime_updates_not_configured")) {
			t.Fatal("unconfigured channel did not fail safely", string(output), err)
		}
		if pid := strings.TrimSpace(string(run("systemctl", "show", "-p", "MainPID", "--value", "monkeyai-runtime"))); pid != afterUpgrade {
			t.Fatal("channel failure stopped service")
		}
	}
	// 模拟入口已切换而记录尚未提交，随后用另一份完整包接续。
	run("systemctl", "stop", "monkeyai-runtime")
	interrupted := record
	interrupted.Pending = updated.Active
	interrupted.RestartAfterUpgrade = true
	checkpoint, err := json.Marshal(interrupted)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile("/etc/monkeyai-runtime/install.json", checkpoint, 0600); err != nil {
		t.Fatal(err)
	}
	replacement := "/root/runtime-replacement-test"
	if err := os.WriteFile(replacement, append(program, []byte("\nreplacement-after-interruption\n")...), 0755); err != nil {
		t.Fatal(err)
	}
	output = run(replacement, "upgrade", "--json")
	if !bytes.Contains(output, []byte(`"online":true`)) || bytes.Contains(output, []byte(`"event":"authorize"`)) {
		t.Fatal("replacement failed to resume", string(output))
	}
	resumed := readRecord()
	if resumed.Pending != nil || resumed.RestartAfterUpgrade || resumed.Active.SHA256 == updated.Active.SHA256 || resumed.Active.SHA256 == record.Active.SHA256 || resumed.Target != record.Target {
		t.Fatal("replacement left an inconsistent record", resumed)
	}
	if after, _ := os.ReadFile(filepath.Join(root, "installation.key")); !bytes.Equal(key, after) {
		t.Fatal("replacement changed identity")
	}
	_ = f.readRemoteSession(t, machine, session)
	installer = replacement
	output = run(installer, "uninstall", "--json")
	if !bytes.Contains(output, []byte(`"event":"stopping_for_uninstall"`)) {
		t.Fatal("uninstall did not stop the active service", string(output))
	}
	if _, err := os.Stat("/etc/systemd/system/monkeyai-runtime.service"); !os.IsNotExist(err) {
		t.Fatal("unit survived uninstall")
	}
	if _, err := os.Stat("/opt/monkeyai-runtime"); !os.IsNotExist(err) {
		t.Fatal("program survived uninstall")
	}
	if after, _ := os.ReadFile(filepath.Join(root, "installation.key")); !bytes.Equal(key, after) {
		t.Fatal("uninstall deleted identity")
	}
	run(installer, args...)
	if after := readRecord(); after.Account != record.Account {
		t.Fatal("reinstallation changed service UID")
	}
	f.mu.Lock()
	afterMachine := f.machine
	f.mu.Unlock()
	if afterMachine != machine {
		t.Fatal("reinstallation changed machine identity")
	}
	_ = f.readRemoteSession(t, machine, session)
	// 主进程异常退出后，systemd 应以同一身份重新启动。
	before := strings.TrimSpace(string(run("systemctl", "show", "-p", "MainPID", "--value", "monkeyai-runtime")))
	run("systemctl", "kill", "--kill-whom=main", "--signal=KILL", "monkeyai-runtime")
	deadline := time.Now().Add(15 * time.Second)
	for {
		after := strings.TrimSpace(string(run("systemctl", "show", "-p", "MainPID", "--value", "monkeyai-runtime")))
		if after != "0" && after != before {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("systemd did not restart the runtime")
		}
		time.Sleep(100 * time.Millisecond)
	}
	if emulated && runtime.GOARCH == "arm64" {
		t.Log("skipping the 5s device reconnect check after SIGKILL on emulated arm64")
	} else {
		f.waitDeviceStatus(t, machine, "online")
	}
	// 彻底卸载须显式确认；拒绝参数时保持现有服务运行。
	before = strings.TrimSpace(string(run("systemctl", "show", "-p", "MainPID", "--value", "monkeyai-runtime")))
	if output, err := exec.Command(installer, "uninstall", "--purge", "--json").CombinedOutput(); err == nil || !bytes.Contains(output, []byte("--yes")) {
		t.Fatal("purge did not require explicit confirmation", string(output), err)
	}
	if pid := strings.TrimSpace(string(run("systemctl", "show", "-p", "MainPID", "--value", "monkeyai-runtime"))); pid != before {
		t.Fatal("unconfirmed purge stopped service")
	}
	run(installer, "uninstall", "--json")
	run(installer, "uninstall", "--purge", "--yes", "--json")
	if _, err := os.Stat(root); !os.IsNotExist(err) {
		t.Fatal("purge retained state", err)
	}
	entries, err := os.ReadDir("/etc/monkeyai-runtime")
	if err != nil || len(entries) != 1 || entries[0].Name() != "install.lock" {
		t.Fatal("purge retained configuration", entries, err)
	}
	if data, err := os.ReadFile(filepath.Join(home, "group-only")); err != nil || string(data) != "group-ready" {
		t.Fatal("purge changed user home", err)
	}
	// 新账号授权族使用新的替身后端，不能把旧设备授权套到新机器身份。
	f = newStandaloneFixture(t)
	if err := os.WriteFile("/etc/monkeyai-runtime/environment.json", []byte(`{"WORKSPACE_CONFIG_ENV":"from_service_config"}`), 0600); err != nil {
		t.Fatal(err)
	}
	run(installer, "setup", "--run-as", "developer", "--server", f.http.URL, "--server-id", f.serverID, "--user", f.userID, "--json")
	if newKey, err := os.ReadFile(filepath.Join(root, "installation.key")); err != nil || bytes.Equal(key, newKey) {
		t.Fatal("fresh installation reused the removed identity", err)
	}
	f.mu.Lock()
	newMachine := f.machine
	f.mu.Unlock()
	if newMachine == machine {
		t.Fatal("fresh installation reused the removed machine ID")
	}
	f.waitDeviceStatus(t, newMachine, "online")
}

func engineChildPID(t *testing.T, pid string) string {
	t.Helper()
	// Go 可从任意 OS 线程启动引擎，Linux 的 children 文件按线程记录。
	var engines []string
	threads, err := filepath.Glob("/proc/" + pid + "/task/*/children")
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range threads {
		data, _ := os.ReadFile(path)
		for _, child := range strings.Fields(string(data)) {
			command, err := os.ReadFile("/proc/" + child + "/cmdline")
			if errors.Is(err, os.ErrNotExist) {
				continue
			}
			args := guestArgs(string(command))
			if err != nil || args[0] == "" {
				t.Fatalf("读取子进程 %s 命令行失败: %v", child, err)
			}
			if args[0] == os.Getenv("MONKEYAI_STANDALONE_ENGINE_BIN") {
				engines = append(engines, child)
			} else if len(args) < 3 || filepath.Base(args[0]) != "monkeyai-node" || filepath.Base(args[1]) != "design.cjs" || args[2] != "--standalone" {
				t.Fatalf("意外的 runtime 子进程 %s (%s)", child, args[0])
			}
		}
	}
	if len(engines) != 1 {
		t.Fatal("expected one matching engine child after shell exec", engines)
	}
	return engines[0]
}

func guestArgs(command string) []string {
	args := strings.Split(strings.TrimSuffix(command, "\x00"), "\x00")
	// binfmt 的 P 标记会在可执行文件路径之后保留原始 argv[0]。
	if len(args) >= 2 && strings.HasPrefix(filepath.Base(args[0]), "qemu-") {
		args = args[1:]
		if len(args) >= 2 && args[0] == args[1] {
			args = args[1:]
		}
	}
	return args
}

func TestGuestArgs(t *testing.T) {
	command := "/cache/monkeyai-node\x00/cache/design.cjs\x00--standalone\x00"
	for _, prefix := range []string{"", "/usr/bin/qemu-aarch64\x00", "/usr/bin/qemu-aarch64\x00/cache/monkeyai-node\x00"} {
		if got := strings.Join(guestArgs(prefix+command), "\x00"); got != strings.TrimSuffix(command, "\x00") {
			t.Fatalf("guestArgs(%q) = %q", prefix+command, got)
		}
	}
}
