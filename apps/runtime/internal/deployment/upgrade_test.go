//go:build !windows

// [INPUT]: 依赖真实安装目录、可控系统服务与内嵌测试包。
// [OUTPUT]: 验证校验先于停机、同包不重启、保留授权及中断恢复。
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
