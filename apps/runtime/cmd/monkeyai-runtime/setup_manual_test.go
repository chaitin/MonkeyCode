//go:build linux

// [INPUT]: 依赖显式测试安装包、无 systemd 的隔离 Linux 容器、真实引擎与 standaloneFixture。
// [OUTPUT]: 验证模糊账号拒绝安装、root 首装与引擎进程 UID、升级权限提示和 JSON 原因码，以及手动模式的维护互斥与卸载。
// [POS]: 安装生命周期的手动模式验收；systemctl 计数桩禁止隐式访问系统服务。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package main

import (
	"bytes"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/deployment"
)

func TestStandaloneManualInstallation(t *testing.T) {
	installer := os.Getenv("MONKEYAI_TEST_MANUAL_INSTALLER")
	if installer == "" || os.Getenv("MONKEYAI_TEST_MANUAL_INSTALL") != "isolated-container" {
		t.Skip("requires the isolated manual installation harness")
	}
	if os.Geteuid() != 0 {
		t.Fatal("test container must run as root")
	}
	init, err := os.ReadFile("/proc/1/comm")
	if err != nil || strings.TrimSpace(string(init)) == "systemd" {
		t.Fatal("manual fixture must not run systemd as PID 1", string(init), err)
	}
	for _, path := range []string{"/run/systemd/system", "/etc/monkeyai-runtime/install.json", "/var/lib/monkeyai-runtime", "/etc/systemd/system/monkeyai-runtime.service"} {
		if _, err := os.Lstat(path); !os.IsNotExist(err) {
			t.Fatal("refusing a systemd or pre-installed test environment", path, err)
		}
	}
	const systemctlCalls = "/opt/manual-systemctl-calls"
	if err := os.WriteFile("/usr/bin/systemctl", []byte("#!/bin/sh\nprintf '%s\\n' \"$*\" >> /opt/manual-systemctl-calls\nexit 99\n"), 0755); err != nil {
		t.Fatal(err)
	}
	assertNoSystemd := func() {
		t.Helper()
		for _, path := range []string{systemctlCalls, "/run/systemd/system", "/etc/systemd/system/monkeyai-runtime.service"} {
			if _, err := os.Lstat(path); !os.IsNotExist(err) {
				data, _ := os.ReadFile(path)
				t.Errorf("manual installation touched systemd: %s: %s (%v)", path, data, err)
			}
		}
	}
	t.Cleanup(assertNoSystemd)
	t.Run("upgrade-requires-root", func(t *testing.T) {
		for _, jsonOutput := range []bool{false, true} {
			args := []string{"upgrade"}
			if jsonOutput {
				args = append(args, "--json")
			}
			cmd := exec.CommandContext(t.Context(), installer, args...)
			cmd.SysProcAttr = &syscall.SysProcAttr{Credential: &syscall.Credential{Uid: 65534, Gid: 65534}}
			var stdout, stderr bytes.Buffer
			cmd.Stdout, cmd.Stderr = &stdout, &stderr
			if err := cmd.Run(); err == nil || cmd.ProcessState == nil || cmd.ProcessState.ExitCode() != 1 {
				t.Fatalf("expected upgrade refusal, got %v: %s", err, stderr.String())
			}
			if jsonOutput {
				var event deployment.Event
				if err := json.Unmarshal(stdout.Bytes(), &event); err != nil || event["event"] != "error" || event["reason"] != "installation_requires_root" || stderr.Len() != 0 {
					t.Fatalf("unexpected JSON response: stdout=%q stderr=%q", stdout.String(), stderr.String())
				}
			} else if stdout.Len() != 0 || !strings.Contains(stderr.String(), "\nsudo monkeyai-runtime upgrade\n") || !strings.Contains(stderr.String(), "保留安装包路径") {
				t.Fatalf("missing upgrade instructions: %q", stderr.String())
			}
		}
	})
	if !t.Run("root-login", func(t *testing.T) { verifyDirectRootInstallation(t, installer, deployment.ServiceManual) }) {
		t.FailNow()
	}
	run := func(name string, args ...string) []byte {
		t.Helper()
		output, err := exec.CommandContext(t.Context(), name, args...).CombinedOutput()
		if err != nil {
			t.Fatalf("%s %v: %v\n%s", name, args, err, output)
		}
		return output
	}
	run("/usr/sbin/groupadd", "--gid", "1551", "workspace-access")
	run("/usr/sbin/useradd", "--create-home", "--user-group", "--uid", "1550", "--groups", "workspace-access", "--shell", "/bin/bash", "developer")
	const home = "/home/developer"
	if err := os.Mkdir(filepath.Join(home, "toolbin"), 0755); err != nil {
		t.Fatal(err)
	}
	profile := filepath.Join(home, ".bash_profile")
	if err := os.WriteFile(profile, []byte("printf 'manual login profile\\n'\nexport WORKSPACE_TEST_ENV=from_login_profile\nexport PATH=\"$HOME/toolbin:$PATH\"\nprintf '%s' \"$(id -u)\" > \"$HOME/profile-uid\"\n"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chown(profile, 1550, 1550); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll("/etc/monkeyai-runtime", 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile("/etc/monkeyai-runtime/environment.json", []byte(`{"WORKSPACE_CONFIG_ENV":"from_service_config"}`), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("SUDO_USER", "developer")
	t.Setenv("SUDO_UID", "1550")
	t.Setenv("ROOT_ONLY_TEST_ENV", "must-not-inherit")
	f := newStandaloneFixture(t)
	output := run(installer, "setup", "--server", f.http.URL, "--server-id", f.serverID, "--user", f.userID, "--json")
	var done deployment.Event
	for _, line := range bytes.Split(bytes.TrimSpace(output), []byte{'\n'}) {
		var event deployment.Event
		if err := json.Unmarshal(line, &event); err != nil {
			t.Fatal("invalid setup event", string(line), err)
		}
		if event["event"] == "done" {
			done = event
		}
	}
	if done["installed"] != true || done["authorized"] != true || done["online"] != false || done["startCommand"] != "sudo '/usr/local/bin/monkeyai-runtime' run" {
		t.Fatal("manual setup did not return the installed, authorized start instruction", string(output))
	}
	readRecord := func() deployment.Record {
		t.Helper()
		data, err := os.ReadFile("/etc/monkeyai-runtime/install.json")
		var record deployment.Record
		var mode struct {
			ServiceMode string `json:"serviceMode"`
		}
		if err != nil || json.Unmarshal(data, &record) != nil || json.Unmarshal(data, &mode) != nil || record.Active == nil || record.Pending != nil || mode.ServiceMode != "manual" {
			t.Fatal("invalid manual installation record", string(data), err)
		}
		return record
	}
	record := readRecord()
	if record.Account.Name != "developer" || record.Account.UID != 1550 || record.Account.Home != home || record.Account.Shell != "/bin/bash" {
		t.Fatal("manual setup lost its sudo caller", record.Account)
	}
	const root = "/var/lib/monkeyai-runtime"
	key, err := os.ReadFile(filepath.Join(root, "installation.key"))
	if err != nil {
		t.Fatal(err)
	}
	installed, err := filepath.EvalSymlinks("/usr/local/bin/monkeyai-runtime")
	if err != nil {
		t.Fatal(err)
	}
	engine := filepath.Join(filepath.Dir(installed), "ohmyagent")
	if info, err := os.Stat(engine); err != nil || !info.Mode().IsRegular() {
		t.Fatal("manual setup did not extract the bundled engine", err)
	}
	t.Setenv("MONKEYAI_STANDALONE_ENGINE_BIN", engine)
	t.Setenv("SUDO_USER", "")
	t.Setenv("SUDO_UID", "")
	status := func() deployment.Status {
		t.Helper()
		var value deployment.Status
		data := run("/usr/local/bin/monkeyai-runtime", "status")
		if err := json.Unmarshal(data, &value); err != nil {
			t.Fatal("invalid installed status", string(data), err)
		}
		return value
	}
	before := status()
	if before.Running || !before.Authorized || before.MachineID == "" {
		t.Fatal("manual setup started a process or lost its authorization", before)
	}
	machine := before.MachineID
	start := func() *runtimeChild {
		t.Helper()
		child := startManualRuntime(t)
		deadline := time.Now().Add(30 * time.Second)
		for {
			select {
			case <-child.done:
				logs, _ := os.ReadFile(child.logs)
				t.Fatal("manual run exited before becoming online", child.err, string(logs))
			default:
			}
			current := status()
			if current.Running && current.PID > 0 && current.MachineID == machine && current.Remote != nil && current.Remote.Phase == "online" {
				assertManualEnvironment(t, current.PID)
				f.waitDeviceStatus(t, machine, "online")
				return child
			}
			if time.Now().After(deadline) {
				logs, _ := os.ReadFile(child.logs)
				t.Fatal("manual run did not become online", current, string(logs))
			}
			time.Sleep(100 * time.Millisecond)
		}
	}
	child := start()
	session := f.readRemoteSession(t, machine, "")
	if session == "" {
		t.Fatal("bundled engine did not create a session")
	}
	program, err := os.ReadFile(installer)
	if err != nil {
		t.Fatal(err)
	}
	upgrade := "/root/runtime-manual-upgrade"
	if err := os.WriteFile(upgrade, append(program, []byte("\nmanual-upgrade-test-build\n")...), 0755); err != nil {
		t.Fatal(err)
	}
	pid := status().PID
	for _, maintenance := range []struct{ binary, operation string }{{upgrade, "upgrade"}, {installer, "uninstall"}} {
		command := exec.CommandContext(t.Context(), maintenance.binary, maintenance.operation, "--json")
		data, err := command.CombinedOutput()
		if err == nil || command.ProcessState == nil || command.ProcessState.ExitCode() != 4 || !bytes.Contains(data, []byte(`"reason":"installation_busy"`)) {
			t.Fatal("running manual process did not reject maintenance", maintenance.operation, string(data), err)
		}
		current := status()
		if !current.Running || current.PID != pid || readRecord().Active.SHA256 != record.Active.SHA256 {
			t.Fatal("rejected maintenance changed the running installation", maintenance.operation, current)
		}
		_ = f.readRemoteSession(t, machine, session)
	}
	child.stop(t)
	f.waitDeviceStatus(t, machine, "offline")
	if current := status(); current.Running || !current.Authorized || current.MachineID != machine {
		t.Fatal("stopping manual run changed authorization or left a process", current)
	}
	output = run(upgrade, "upgrade", "--json")
	if !bytes.Contains(output, []byte(`"event":"upgraded"`)) || !bytes.Contains(output, []byte(`"running":false`)) || bytes.Contains(output, []byte(`"event":"authorize"`)) {
		t.Fatal("stopped manual upgrade did not preserve its state", string(output))
	}
	updated := readRecord()
	if updated.Account != record.Account || updated.Target != record.Target || updated.Active.SHA256 == record.Active.SHA256 || updated.RestartAfterUpgrade {
		t.Fatal("manual upgrade changed ownership or requested an automatic restart", updated)
	}
	if after, err := os.ReadFile(filepath.Join(root, "installation.key")); err != nil || !bytes.Equal(key, after) {
		t.Fatal("manual upgrade changed identity", err)
	}
	if current := status(); current.Running || !current.Authorized || current.MachineID != machine {
		t.Fatal("manual upgrade started a process or lost authorization", current)
	}
	child = start()
	_ = f.readRemoteSession(t, machine, session)
	child.stop(t)
	f.waitDeviceStatus(t, machine, "offline")
	output = run(upgrade, "uninstall", "--json")
	if !bytes.Contains(output, []byte(`"event":"uninstalled"`)) || !bytes.Contains(output, []byte(`"dataPreserved":true`)) {
		t.Fatal("manual uninstall did not preserve data", string(output))
	}
	for _, path := range []string{"/usr/local/bin/monkeyai-runtime", "/opt/monkeyai-runtime"} {
		if _, err := os.Lstat(path); !os.IsNotExist(err) {
			t.Fatal("manual uninstall retained program files", path, err)
		}
	}
	if after, err := os.ReadFile(filepath.Join(root, "installation.key")); err != nil || !bytes.Equal(key, after) {
		t.Fatal("manual uninstall deleted identity", err)
	}
	run(upgrade, "uninstall", "--purge", "--yes", "--json")
	if _, err := os.Lstat(root); !os.IsNotExist(err) {
		t.Fatal("manual purge retained state", err)
	}
	assertNoSystemd()
}

// 在普通账号创建前，以设置页给出的 setup 参数验证 root 安装、授权和执行。
func verifyDirectRootInstallation(t *testing.T, installer, mode string) {
	t.Helper()
	for _, tc := range []struct {
		args   []string
		env    []string
		reason string
	}{
		{args: []string{"--run-as="}, reason: "--run-as 需要指定"},
		{env: []string{"SUDO_USER=", "SUDO_UID="}, reason: "installation_run_user_required"},
		{env: []string{"SUDO_GID=1000"}, reason: "installation_run_user_required"},
		{env: []string{"SUDO_COMMAND=/bin/sh"}, reason: "installation_run_user_required"},
	} {
		cmd := exec.CommandContext(t.Context(), installer, append([]string{"setup", "--install-only", "--json"}, tc.args...)...)
		cmd.Env = append(os.Environ(), tc.env...)
		if output, err := cmd.CombinedOutput(); err == nil || !bytes.Contains(output, []byte(tc.reason)) {
			t.Fatalf("ambiguous identity accepted or wrong diagnostic: args=%v env=%v err=%v output=%s", tc.args, tc.env, err, output)
		}
		if _, err := os.Stat("/etc/monkeyai-runtime/install.json"); !os.IsNotExist(err) {
			t.Fatal("refused setup left an installation record", err)
		}
	}
	f := newStandaloneFixture(t)
	run := func(args ...string) []byte {
		t.Helper()
		data, err := exec.CommandContext(t.Context(), installer, args...).CombinedOutput()
		if err != nil {
			t.Fatalf("%v: %v\n%s", args, err, data)
		}
		return data
	}
	run("setup", "--server", f.http.URL, "--server-id", f.serverID, "--user", f.userID)
	var record deployment.Record
	data, err := os.ReadFile("/etc/monkeyai-runtime/install.json")
	if err != nil || json.Unmarshal(data, &record) != nil || record.Account.Name != "root" || record.Account.UID != 0 || record.ServiceMode != mode {
		t.Fatal("wrong root installation record", record.Account, record.ServiceMode, err)
	}
	readStatus := func() deployment.Status {
		t.Helper()
		var status deployment.Status
		if err := json.Unmarshal(run("status"), &status); err != nil {
			t.Fatal(err)
		}
		return status
	}
	status := readStatus()
	if !status.Authorized || status.MachineID == "" {
		t.Fatal("root setup did not authorize the device")
	}
	var child *runtimeChild
	if mode == deployment.ServiceManual {
		child = startManualRuntime(t)
	}
	deadline := time.Now().Add(30 * time.Second)
	for {
		status = readStatus()
		if status.Running && status.PID > 0 && status.Remote != nil && status.Remote.Phase == "online" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("root runtime did not go online", status)
		}
		time.Sleep(100 * time.Millisecond)
	}
	binary, err := filepath.EvalSymlinks("/usr/local/bin/monkeyai-runtime")
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("MONKEYAI_STANDALONE_ENGINE_BIN", filepath.Join(filepath.Dir(binary), "ohmyagent"))
	if session := f.readRemoteSession(t, status.MachineID, ""); session == "" {
		t.Fatal("root runtime did not execute the engine task")
	}
	pid := strconv.Itoa(status.PID)
	for _, process := range []string{pid, engineChildPID(t, pid)} {
		proc, err := os.ReadFile("/proc/" + process + "/status")
		if err != nil || !bytes.Contains(proc, []byte("\nUid:\t0\t0\t0\t0\n")) {
			t.Fatal("expected UID 0 for process", process, err)
		}
	}
	if child != nil {
		child.stop(t)
	}
	run("uninstall", "--purge", "--yes", "--json")
}

// 运行实际安装入口；stdin 关闭，SIGINT 模拟用户在前台按 Ctrl+C。
func startManualRuntime(t *testing.T) *runtimeChild {
	t.Helper()
	log, err := os.CreateTemp(t.TempDir(), "manual-runtime-")
	if err != nil {
		t.Fatal(err)
	}
	command := exec.Command("/usr/local/bin/monkeyai-runtime", "run")
	command.Stdout, command.Stderr = log, log
	command.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	child := &runtimeChild{cmd: command, done: make(chan struct{}), logs: log.Name()}
	if err := command.Start(); err != nil {
		log.Close()
		t.Fatal(err)
	}
	go func() {
		child.err = command.Wait()
		log.Close()
		close(child.done)
	}()
	t.Cleanup(func() {
		select {
		case <-child.done:
		default:
			_ = syscall.Kill(-command.Process.Pid, syscall.SIGKILL)
			<-child.done
		}
		if t.Failed() {
			data, _ := os.ReadFile(child.logs)
			t.Logf("manual run output:\n%s", data)
		}
	})
	return child
}

func assertManualEnvironment(t *testing.T, pid int) {
	t.Helper()
	path := "/proc/" + strconv.Itoa(pid)
	data, err := os.ReadFile(path + "/environ")
	if err != nil {
		t.Fatal(err)
	}
	environment := map[string]string{}
	for _, entry := range strings.Split(string(data), "\x00") {
		key, value, _ := strings.Cut(entry, "=")
		environment[key] = value
	}
	if environment["HOME"] != "/home/developer" || environment["SHELL"] != "/bin/bash" || environment["WORKSPACE_TEST_ENV"] != "from_login_profile" || environment["WORKSPACE_CONFIG_ENV"] != "from_service_config" || !strings.HasPrefix(environment["PATH"], "/home/developer/toolbin:") || environment["ROOT_ONLY_TEST_ENV"] != "" {
		t.Fatal("manual run did not restore the recorded user environment")
	}
	data, err = os.ReadFile(path + "/status")
	if err != nil {
		t.Fatal(err)
	}
	uid, groups := "", ""
	for _, line := range strings.Split(string(data), "\n") {
		if strings.HasPrefix(line, "Uid:") {
			uid = strings.TrimPrefix(line, "Uid:")
		}
		if strings.HasPrefix(line, "Groups:") {
			groups = strings.TrimPrefix(line, "Groups:")
		}
	}
	if strings.Join(strings.Fields(uid), " ") != "1550 1550 1550 1550" || !strings.Contains(" "+strings.Join(strings.Fields(groups), " ")+" ", " 1551 ") {
		t.Fatal("manual run lost the recorded UID or supplementary groups", uid, groups)
	}
	if cwd, err := os.Readlink(path + "/cwd"); err != nil || cwd != "/home/developer" {
		t.Fatal("manual run did not start in the recorded home", cwd, err)
	}
	if data, err := os.ReadFile("/home/developer/profile-uid"); err != nil || string(data) != "1550" {
		t.Fatal("manual login profile ran under the wrong UID", string(data), err)
	}
}
