//go:build !windows

// [INPUT]: 依赖隔离安装目录、模拟 systemd 与真实文件锁。
// [OUTPUT]: 验证自动停服、保留数据、彻底删除、失败重试及维护锁连续性。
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
