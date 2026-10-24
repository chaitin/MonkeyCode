//go:build !windows

// [INPUT]: 依赖真实安装目录、可控系统适配和现有升级夹具。
// [OUTPUT]: 验证手动安装、托管方式固定、前台锁与维护拒绝，不触碰不存在或其他归属的服务。
// [POS]: 无 systemd 路径的事务回归；真实进程与信号由 Linux 安装套件验证。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package deployment

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestManualInstallationAndForegroundKeepTheirMode(t *testing.T) {
	m, system := deploymentFixture(t)
	system.withoutService = true
	var completed Event
	m.Emit = func(event Event) {
		if event["event"] == "done" {
			completed = event
		}
	}
	if err := m.Setup(t.Context(), Options{InstallOnly: true, RunAs: system.account.Name}); err != nil {
		t.Fatal(err)
	}
	if completed["authorized"] != false || completed["online"] != false || completed["serviceMode"] != ServiceManual {
		t.Fatal("preinstall must not claim authorization or online", completed)
	}
	// systemd 后来可用，也不能把既有手动安装转换成系统服务。
	system.withoutService = false
	if err := m.Setup(t.Context(), Options{Target: Target{Server: "http://server.test"}}); err != nil {
		t.Fatal(err)
	}
	record, err := m.Installed(t.Context())
	if err != nil || record.ServiceMode != ServiceManual || record.Active == nil || completed["authorized"] != true || completed["online"] != false {
		t.Fatal("wrong manual installation", record, completed, err)
	}
	if command, ok := completed["startCommand"].(string); !ok || !strings.Contains(command, m.Paths.Link) || !strings.HasSuffix(command, " run") {
		t.Fatal("missing copyable startup command", completed)
	}
	if _, err := os.Stat(m.Paths.Unit); !os.IsNotExist(err) || system.active {
		t.Fatal("manual setup created or started a service", err)
	}
	for _, call := range system.calls {
		if call != "login" && call != "status" {
			t.Fatal("manual mode invoked service supervision", system.calls)
		}
	}
	system.foreground = func() error {
		// 启动阶段也持有安装锁，不能趁实际 runtime 还没写快照进入维护。
		if err := m.Upgrade(t.Context()); !errors.Is(err, ErrBusy) {
			t.Fatal("upgrade raced with foreground startup", err)
		}
		if err := m.Uninstall(t.Context(), false); !errors.Is(err, ErrBusy) {
			t.Fatal("uninstall raced with foreground startup", err)
		}
		if err := m.RunForeground(t.Context()); !errors.Is(err, ErrBusy) {
			t.Fatal("duplicate foreground startup accepted", err)
		}
		return nil
	}
	if err := m.RunForeground(t.Context()); err != nil {
		t.Fatal(err)
	}
}

func TestManualMaintenanceRejectsRunningAndNeverStartsService(t *testing.T) {
	m, system := deploymentFixture(t)
	system.withoutService = true
	if err := m.Setup(t.Context(), Options{Target: Target{Server: "http://server.test"}}); err != nil {
		t.Fatal(err)
	}
	before, _ := m.readRecord()
	path := filepath.Join(m.Paths.Config, "install.json")
	bytesBefore, _ := os.ReadFile(path)
	system.status.Busy, system.status.Running, system.status.PID = true, true, 42
	if err := m.Upgrade(t.Context()); !errors.Is(err, ErrBusy) {
		t.Fatal("same-package maintenance accepted while running", err)
	}
	if err := m.Uninstall(t.Context(), true); !errors.Is(err, ErrBusy) {
		t.Fatal("running manual process was uninstalled", err)
	}
	if after, _ := os.ReadFile(path); !bytes.Equal(after, bytesBefore) || !system.status.Authorized {
		t.Fatal("rejected maintenance changed installation or credentials")
	}
	system.status.Busy, system.status.Running, system.status.PID = false, false, 0
	if err := os.WriteFile(m.Executable, []byte("new manual runtime"), 0755); err != nil {
		t.Fatal(err)
	}
	system.calls = nil
	if err := m.Upgrade(t.Context()); err != nil {
		t.Fatal(err)
	}
	after, err := m.Installed(t.Context())
	if err != nil || after.ServiceMode != ServiceManual || after.Target != before.Target || after.Account != before.Account || *after.Active == *before.Active || after.Pending != nil || after.RestartAfterUpgrade || system.active {
		t.Fatal("manual upgrade lost identity or started service", after, err)
	}
	if strings.Contains(strings.Join(system.calls, ","), "login") {
		t.Fatal("manual upgrade repeated authorization")
	}
	after.Pending = after.Active
	if err := m.saveRecord(after); err != nil {
		t.Fatal(err)
	}
	if err := m.RunForeground(t.Context()); err == nil || err.Error() != "runtime_upgrade_incomplete" {
		t.Fatal("started an uncommitted version", err)
	}
	if err := m.Upgrade(t.Context()); err != nil {
		t.Fatal("cannot recover manual checkpoint", err)
	}
	if err := m.Uninstall(t.Context(), false); err != nil {
		t.Fatal(err)
	}
	if err := m.Uninstall(t.Context(), true); err != nil {
		t.Fatal("cannot purge retained manual state", err)
	}
	if _, err := os.Stat(m.Paths.State); !os.IsNotExist(err) {
		t.Fatal("manual purge left state", err)
	}
}

func TestSystemdInstallationDoesNotSilentlyBecomeManual(t *testing.T) {
	m, system, _ := upgradeFixture(t)
	system.withoutService = true
	for _, operation := range []func() error{
		func() error { return m.Setup(t.Context(), Options{Target: Target{Server: "http://server.test"}}) },
		func() error { return m.Upgrade(t.Context()) },
		func() error { return m.Uninstall(t.Context(), false) },
	} {
		if err := operation(); err == nil || err.Error() != "systemd_required" {
			t.Fatal("lost systemd was treated as manual", err)
		}
	}
	record, err := m.readRecord()
	if err != nil || record.ServiceMode != ServiceSystemd || !system.active {
		t.Fatal("failed maintenance changed supervision", record, err)
	}
}

func TestManualInstallationRejectsForeignUnit(t *testing.T) {
	m, system := deploymentFixture(t)
	system.withoutService = true
	if err := m.Setup(t.Context(), Options{InstallOnly: true, RunAs: system.account.Name}); err != nil {
		t.Fatal(err)
	}
	unit := []byte(unitMarker + "[Service]\nExecStart=/bin/true\n")
	if err := os.WriteFile(m.Paths.Unit, unit, 0600); err != nil {
		t.Fatal(err)
	}
	if err := m.Uninstall(t.Context(), true); !errors.Is(err, ErrConflict) {
		t.Fatal("manual uninstall accepted a systemd unit", err)
	}
	if after, _ := os.ReadFile(m.Paths.Unit); !bytes.Equal(after, unit) {
		t.Fatal("manual uninstall deleted another service")
	}
}
