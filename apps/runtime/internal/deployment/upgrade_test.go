//go:build !windows

// [INPUT]: 依赖真实安装目录、可控系统服务与内嵌测试包。
// [OUTPUT]: 验证校验先于停机、同包不重启、保留授权及换包后的中断恢复。
// [POS]: 升级事务回归；真实 systemd 与引擎由命令包验收。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package deployment

import (
	"context"
	"errors"
	"os"
	"strings"
	"testing"
)

func upgradeFixture(t *testing.T) (*Manager, *fakeSystem, *Record) {
	t.Helper()
	m, system := deploymentFixture(t)
	if err := m.Setup(context.Background(), Options{Target: Target{Server: "http://server.test"}}); err != nil {
		t.Fatal(err)
	}
	record, err := m.readRecord()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(m.Executable, []byte("new runtime fixture"), 0755); err != nil {
		t.Fatal(err)
	}
	system.calls = nil
	return m, system, record
}

func TestUpgradePreparesBeforeStopAndPreservesInstallation(t *testing.T) {
	m, system, previous := upgradeFixture(t)
	candidate, _ := packageFile(m.Executable, m.Bundle.Info.Version)
	system.beforeService = func(action string) {
		if action != "stop" {
			return
		}
		if _, err := os.Stat(m.binary(candidate)); err != nil {
			t.Fatal("stopped before runtime was prepared", err)
		}
		if _, err := m.Bundle.InstalledEngine(m.binary(candidate)); err != nil {
			t.Fatal("stopped before engine was verified", err)
		}
		if link, _ := os.Readlink(m.Paths.Link); link != m.binary(*previous.Active) {
			t.Fatal("switched running service")
		}
	}
	if err := m.Upgrade(context.Background()); err != nil {
		t.Fatal(err)
	}
	joined := strings.Join(system.calls, ",")
	if !system.active || strings.Count(joined, "stop") != 1 || strings.Count(joined, "start") != 1 || strings.Contains(joined, "login") || strings.Contains(joined, "enable") {
		t.Fatal("wrong maintenance sequence", joined)
	}
	next, err := m.readRecord()
	if err != nil || next.Account != previous.Account || next.Target != previous.Target || next.Pending != nil || next.RestartAfterUpgrade || *next.Active != candidate {
		t.Fatal("upgrade changed ownership or lost its checkpoint", next, err)
	}
	system.calls = nil
	if err := m.Upgrade(context.Background()); err != nil || len(system.calls) != 0 {
		t.Fatal("same package restarted service", system.calls, err)
	}
}

func TestUpgradeDoesNotStopForInvalidBundleOrDowngrade(t *testing.T) {
	for _, reason := range []string{"bundle", "downgrade"} {
		t.Run(reason, func(t *testing.T) {
			m, system, previous := upgradeFixture(t)
			if reason == "bundle" {
				m.Bundle.Info.EngineSHA256 = strings.Repeat("0", 64)
			} else {
				m.Bundle.Info.Version = "26.1018.1"
			}
			if err := m.Upgrade(context.Background()); err == nil {
				t.Fatal("accepted invalid package")
			}
			if !system.active || strings.Contains(strings.Join(system.calls, ","), "stop") {
				t.Fatal("stopped before validation")
			}
			if link, _ := os.Readlink(m.Paths.Link); link != m.binary(*previous.Active) {
				t.Fatal("changed active command")
			}
		})
	}
}

func TestUpgradeResumesAfterServiceFailures(t *testing.T) {
	for _, action := range []string{"stop", "daemon-reload", "start"} {
		t.Run(action, func(t *testing.T) {
			m, system, previous := upgradeFixture(t)
			system.serviceFailure = map[string]int{action: 1}
			if err := m.Upgrade(context.Background()); err == nil {
				t.Fatal("ignored maintenance failure")
			}
			interrupted, err := m.readRecord()
			if err != nil || !interrupted.RestartAfterUpgrade {
				t.Fatal("lost the restart intention", err)
			}
			if err := m.Upgrade(context.Background()); err != nil {
				t.Fatal("could not resume upgrade", err)
			}
			after, err := m.readRecord()
			if err != nil || after.RestartAfterUpgrade || after.Pending != nil || after.Target != previous.Target || !system.active {
				t.Fatal("resume did not restore service", after, err)
			}
			if strings.Contains(strings.Join(system.calls, ","), "login") {
				t.Fatal("upgrade repeated device authorization")
			}
		})
	}
}

func TestUpgradePreservesStoppedServiceAndRejectsUnmanagedProcess(t *testing.T) {
	for _, unmanaged := range []bool{false, true} {
		m, system, _ := upgradeFixture(t)
		system.active = false
		system.status.Busy, system.status.Running = unmanaged, unmanaged
		err := m.Upgrade(context.Background())
		if unmanaged && !errors.Is(err, ErrBusy) || !unmanaged && err != nil {
			t.Fatal("wrong inactive handling", unmanaged, err)
		}
		if strings.Contains(strings.Join(system.calls, ","), "stop") || strings.Contains(strings.Join(system.calls, ","), "start") {
			t.Fatal("changed inactive service state", system.calls)
		}
	}
}

func TestUpgradeClearsLateCheckpointWithoutRestart(t *testing.T) {
	m, system, _ := upgradeFixture(t)
	if err := m.Upgrade(context.Background()); err != nil {
		t.Fatal(err)
	}
	record, _ := m.readRecord()
	record.RestartAfterUpgrade = true
	if err := m.saveRecord(record); err != nil {
		t.Fatal(err)
	}
	system.calls = nil
	if err := m.Upgrade(context.Background()); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(strings.Join(system.calls, ","), "stop") || strings.Contains(strings.Join(system.calls, ","), "start") {
		t.Fatal("restarted an already healthy upgrade", system.calls)
	}
}

func TestStoppedUpgradeRetainsCheckpointUntilReloadSucceeds(t *testing.T) {
	m, system, before := upgradeFixture(t)
	system.active, system.status.Running, system.status.Busy = false, false, false
	system.status.PID = 0
	system.serviceFailure = map[string]int{"daemon-reload": 1}
	if err := m.Upgrade(t.Context()); err == nil {
		t.Fatal("ignored reload failure")
	}
	pending, err := m.readRecord()
	if err != nil || pending.Pending == nil || *pending.Active != *before.Active || pending.RestartAfterUpgrade {
		t.Fatal("lost stopped-service recovery checkpoint", pending, err)
	}
	system.calls = nil
	if err := m.Upgrade(t.Context()); err != nil {
		t.Fatal(err)
	}
	joined := strings.Join(system.calls, ",")
	if !strings.Contains(joined, "daemon-reload") || strings.Contains(joined, "start") {
		t.Fatal("retry must reload without starting the stopped service", joined)
	}
	if done, err := m.readRecord(); err != nil || done.Pending != nil {
		t.Fatal("recovery did not finish", done, err)
	}
}

func TestUpgradeReplacesPendingPackageWithoutLosingEntrypoint(t *testing.T) {
	for _, running := range []bool{true, false} {
		for _, nextVersion := range []string{"26.1020.1", "26.1021.1"} {
			m, system, before := upgradeFixture(t)
			if !running {
				system.active, system.status.Running, system.status.Busy, system.status.PID = false, false, false, 0
			}
			m.Bundle.Info.Version = "26.1020.1"
			system.serviceFailure = map[string]int{"daemon-reload": 1}
			if err := m.Upgrade(t.Context()); err == nil {
				t.Fatal("expected interrupted reload")
			}
			pending, err := m.Installed(t.Context())
			if err != nil || pending.Pending == nil {
				t.Fatal("lost pending package", err)
			}
			if link, _ := os.Readlink(m.Paths.Link); link != m.binary(*pending.Pending) {
				t.Fatal("fixture did not switch entrypoint")
			}
			m.Bundle.Info.Version = nextVersion
			if err := os.WriteFile(m.Executable, []byte("replacement runtime fixture"), 0755); err != nil {
				t.Fatal(err)
			}
			candidate, err := packageFile(m.Executable, nextVersion)
			if err != nil {
				t.Fatal(err)
			}
			system.calls = nil
			if err := m.Upgrade(t.Context()); err != nil {
				t.Fatal("replacement cannot resume", err)
			}
			after, err := m.Installed(t.Context())
			if err != nil || after.Pending != nil || after.RestartAfterUpgrade || after.Account != before.Account || after.Target != before.Target || *after.Active != candidate {
				t.Fatal("invalid recovered record", after, err)
			}
			if link, _ := os.Readlink(m.Paths.Link); link != m.binary(candidate) {
				t.Fatal("entrypoint did not select replacement")
			}
			if system.active != running || strings.Contains(strings.Join(system.calls, ","), "login") {
				t.Fatal("changed state or repeated authorization", system.calls)
			}
		}
	}
}

func TestReplacementFailureKeepsBothRecoveryEntryAndCheckpoint(t *testing.T) {
	m, system, _ := upgradeFixture(t)
	for _, version := range []string{"26.1020.1", "26.1021.1"} {
		m.Bundle.Info.Version = version
		if err := os.WriteFile(m.Executable, []byte(version), 0755); err != nil {
			t.Fatal(err)
		}
		system.serviceFailure = map[string]int{"daemon-reload": 1}
		if err := m.Upgrade(t.Context()); err == nil {
			t.Fatal("expected interrupted reload")
		}
		record, err := m.Installed(t.Context())
		if err != nil || record.Pending == nil || record.Pending.Version != version {
			t.Fatal("replacement destroyed recovery", record, err)
		}
	}
	if err := m.Upgrade(t.Context()); err != nil {
		t.Fatal("same replacement could not finish", err)
	}
}
