//go:build !windows

// [INPUT]: 依赖隔离安装目录、模拟 systemd 与真实文件锁。
// [OUTPUT]: 验证停服、数据保留、未完成安装清理、重复卸载和维护期间的命令互斥。
// [POS]: 卸载事务回归；不操作宿主服务或用户数据。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package deployment

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/filelock"
	"github.com/chaitin/MonkeyAI/runtime/internal/installation"
)

func TestUninstallStopsServiceAndPreservesData(t *testing.T) {
	m, system, before := upgradeFixture(t)
	marker := filepath.Join(m.Paths.State, "session-marker")
	if err := os.WriteFile(marker, []byte("preserved"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := m.Uninstall(t.Context(), false); err != nil {
		t.Fatal(err)
	}
	calls := strings.Join(system.calls, ",")
	if strings.Count(calls, "stop") != 1 || strings.Index(calls, "stop") > strings.Index(calls, "logout") || system.active {
		t.Fatal("wrong stop/revoke sequence", calls)
	}
	for _, path := range []string{m.Paths.Program, m.Paths.Unit, m.Paths.Link} {
		if _, err := os.Lstat(path); !errors.Is(err, os.ErrNotExist) {
			t.Fatal("installation entry survived", path, err)
		}
	}
	after, err := m.readRecord()
	if err != nil || after == nil || !after.Removed || after.Account != before.Account || after.Target != before.Target {
		t.Fatal("lost retained installation identity", after, err)
	}
	if data, err := os.ReadFile(marker); err != nil || string(data) != "preserved" {
		t.Fatal("default uninstall deleted session data", err)
	}
}

func TestUninstallCanCleanAnAbortedFirstSetup(t *testing.T) {
	m, system := deploymentFixture(t)
	system.loginError = errors.New("access_denied")
	if err := m.Setup(t.Context(), Options{Target: Target{Server: "http://server.test"}}); err == nil {
		t.Fatal("expected authorization refusal")
	}
	if record, err := m.readRecord(); err != nil || record.Active != nil || record.Pending == nil {
		t.Fatal("wrong incomplete fixture", record, err)
	}
	if err := m.Uninstall(t.Context(), true); err != nil {
		t.Fatal("could not remove incomplete install", err)
	}
	if record, err := m.readRecord(); err != nil || record != nil {
		t.Fatal("retained aborted record", record, err)
	}
	if strings.Contains(strings.Join(system.calls, ","), "disable") {
		t.Fatal("tried disabling a unit that was never created")
	}
}

func TestUninstallCanPurgeAfterDefaultUninstall(t *testing.T) {
	m, system, _ := upgradeFixture(t)
	if err := m.Uninstall(t.Context(), false); err != nil {
		t.Fatal(err)
	}
	system.calls = nil
	if err := m.Uninstall(t.Context(), true); err != nil {
		t.Fatal("could not purge retained data", err)
	}
	if strings.Contains(strings.Join(system.calls, ","), "disable") {
		t.Fatal("disabled a missing unit", system.calls)
	}
	if _, err := os.Stat(m.Paths.State); !os.IsNotExist(err) {
		t.Fatal("state survived purge", err)
	}
}

func TestUninstallStopsWhenAnotherCommandWinsAfterLogout(t *testing.T) {
	m, system, _ := upgradeFixture(t)
	var commandLock *filelock.Lock
	defer func() {
		if commandLock != nil {
			commandLock.Release()
		}
	}()
	system.afterCommand = func(command string) {
		if command != "logout" {
			return
		}
		var err error
		commandLock, err = filelock.TryLock(installation.MaintenanceLockPath(m.Paths.State))
		if err != nil {
			t.Fatal(err)
		}
	}
	if err := m.Uninstall(t.Context(), true); !errors.Is(err, ErrBusy) {
		t.Fatal("deleted while another command entered", err)
	}
	for _, path := range []string{m.Paths.State, m.Paths.Unit, m.Paths.Program} {
		if _, err := os.Stat(path); err != nil {
			t.Fatal("removed active installation data", path, err)
		}
	}
}

func TestUninstallKeepsMaintenanceLockThroughAllDeletion(t *testing.T) {
	m, system, _ := upgradeFixture(t)
	verifyBusy := func() {
		t.Helper()
		lock, err := filelock.TryLock(installation.MaintenanceLockPath(m.Paths.State))
		if lock != nil {
			lock.Release()
		}
		if !errors.Is(err, filelock.ErrBusy) {
			t.Fatal("new command entered during deletion", err)
		}
	}
	system.beforeService = func(action string) {
		if action == "disable" || action == "daemon-reload" {
			verifyBusy()
		}
	}
	m.Emit = func(event Event) {
		if event["event"] == "uninstalled" {
			verifyBusy()
		}
	}
	if err := m.Uninstall(t.Context(), true); err != nil {
		t.Fatal(err)
	}
	lock, err := filelock.TryLock(installation.MaintenanceLockPath(m.Paths.State))
	if err != nil {
		t.Fatal("maintenance lock leaked", err)
	}
	lock.Release()
}

func TestUninstallRetriesServiceCleanupFailures(t *testing.T) {
	for _, action := range []string{"disable", "daemon-reload"} {
		t.Run(action, func(t *testing.T) {
			m, system, _ := upgradeFixture(t)
			system.serviceFailure = map[string]int{action: 1}
			if err := m.Uninstall(t.Context(), true); err == nil {
				t.Fatal("ignored service cleanup failure")
			}
			if _, err := os.Stat(m.Paths.State); err != nil {
				t.Fatal("deleted data before service cleanup completed", err)
			}
			if err := m.Uninstall(t.Context(), true); err != nil {
				t.Fatal("cleanup could not resume", err)
			}
			if record, err := m.readRecord(); err != nil || record != nil {
				t.Fatal("retained cleanup record", record, err)
			}
		})
	}
}

func TestPurgeClearsConfigurationWithoutReplacingMaintenanceLock(t *testing.T) {
	m, system, _ := upgradeFixture(t)
	lockPath := filepath.Join(m.Paths.Config, "install.lock")
	before, err := os.Stat(lockPath)
	if err != nil {
		t.Fatal(err)
	}
	external := t.TempDir()
	marker := filepath.Join(external, "keep")
	if err := os.WriteFile(marker, []byte("outside"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{filepath.Join(m.Paths.Config, "external-config"), filepath.Join(m.Paths.State, "external-workspace")} {
		if err := os.Symlink(external, path); err != nil {
			t.Fatal(err)
		}
	}
	m.Emit = func(event Event) {
		if event["event"] != "uninstalled" {
			return
		}
		lock, err := filelock.TryLock(lockPath)
		if lock != nil {
			lock.Release()
		}
		if !errors.Is(err, filelock.ErrBusy) {
			t.Fatal("purge split the maintenance lock", err)
		}
	}
	if err := m.Uninstall(t.Context(), true); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(m.Paths.State); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("purge retained data", err)
	}
	entries, err := os.ReadDir(m.Paths.Config)
	if err != nil || len(entries) != 1 || entries[0].Name() != "install.lock" {
		t.Fatal("purge retained installation configuration", entries, err)
	}
	after, err := os.Stat(lockPath)
	if err != nil || !os.SameFile(before, after) {
		t.Fatal("maintenance lock replaced", err)
	}
	if data, err := os.ReadFile(marker); err != nil || string(data) != "outside" {
		t.Fatal("purge followed an external link", err)
	}
	// 原记录已删除，首次安装可选择另一个运行账号，不继承旧归属。
	system.account.Name = "new-user"
	if err := m.Setup(t.Context(), Options{InstallOnly: true, RunAs: "new-user"}); err != nil {
		t.Fatal("purge prevented fresh installation", err)
	}
	if record, err := m.readRecord(); err != nil || record.Account.Name != "new-user" {
		t.Fatal("fresh installation retained old ownership", record, err)
	}
}

func TestUninstallRejectsUnmanagedProcessesAndRecoversStopFailure(t *testing.T) {
	for _, scenario := range []string{"manual-process", "different-pid", "stop-failed"} {
		t.Run(scenario, func(t *testing.T) {
			m, system, _ := upgradeFixture(t)
			original, _ := os.ReadFile(filepath.Join(m.Paths.Config, "install.json"))
			switch scenario {
			case "manual-process":
				system.active = false
			case "different-pid":
				system.pidOverride = "999"
			case "stop-failed":
				system.serviceFailure = map[string]int{"stop": 1}
			}
			if err := m.Uninstall(t.Context(), true); err == nil {
				t.Fatal("uninstall ignored an unsafe stop")
			}
			after, err := os.ReadFile(filepath.Join(m.Paths.Config, "install.json"))
			if err != nil || !bytes.Equal(original, after) || strings.Contains(strings.Join(system.calls, ","), "logout") {
				t.Fatal("failed stop changed authorization or record", err)
			}
			for _, path := range []string{m.Paths.Program, m.Paths.State, m.Paths.Unit, m.Paths.Link} {
				if _, err := os.Lstat(path); err != nil {
					t.Fatal("failed stop removed installation", path, err)
				}
			}
			if scenario == "stop-failed" {
				if err := m.Uninstall(t.Context(), true); err != nil {
					t.Fatal("could not retry uninstall", err)
				}
			}
		})
	}
}
