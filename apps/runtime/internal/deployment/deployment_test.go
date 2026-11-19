//go:build !windows

// [INPUT]: 依赖真实隔离目录、内嵌测试包与可控系统监督器。
// [OUTPUT]: 验证安装授权、身份恢复、首次安装中断后换包重试及文件冲突。
// [POS]: 安装事务回归；实际 UID 切换和 systemd 另由 Linux 原生套件验证。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package deployment

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/bundledengine"
	"github.com/chaitin/MonkeyAI/runtime/internal/installation"
)

type fakeSystem struct {
	account        Account
	status         Status
	calls          []string
	loginError     error
	active         bool
	serviceFailure map[string]int
	beforeService  func(string)
	pidOverride    string
	afterCommand   func(string)
	unit           string
	withoutService bool
	foreground     func() error
}

func (*fakeSystem) Check(context.Context) error                      { return nil }
func (s *fakeSystem) ServiceAvailable(context.Context) (bool, error) { return !s.withoutService, nil }
func (s *fakeSystem) Foreground(_ context.Context, account Account, binary string, args []string, env map[string]string) error {
	if account != s.account || env["HOME"] != account.Home || len(args) == 0 || args[0] != "serve" || binary == "" {
		return errors.New("wrong foreground identity or command")
	}
	s.calls = append(s.calls, "foreground")
	if s.foreground != nil {
		return s.foreground()
	}
	return nil
}
func (s *fakeSystem) Account(_ context.Context, requested string, expected *Account) (Account, error) {
	if expected != nil && s.account != *expected || requested != "" && requested != s.account.Name {
		return Account{}, ErrConflict
	}
	return s.account, nil
}
func (s *fakeSystem) Service(_ context.Context, action string) (string, error) {
	if s.withoutService {
		return "", errors.New("unexpected_systemd_call")
	}
	s.calls = append(s.calls, action)
	if s.beforeService != nil {
		s.beforeService(action)
	}
	if s.serviceFailure[action] > 0 {
		s.serviceFailure[action]--
		return "", errors.New("systemd_" + action + "_failed")
	}
	if action == "disable" && s.unit != "" {
		if _, err := os.Stat(s.unit); os.IsNotExist(err) {
			return "", errors.New("systemd_disable_failed")
		}
	}
	if action == "start" {
		s.active = true
		s.status.Running = true
		s.status.Busy = true
		s.status.PID = 100
		_ = json.Unmarshal([]byte(`{"phase":"online"}`), &s.status.Remote)
	}
	if action == "stop" {
		s.active, s.status.Running, s.status.Busy = false, false, false
		s.status.PID = 0
	}
	if action == "pid" {
		if s.pidOverride != "" {
			return s.pidOverride, nil
		}
		return strconv.Itoa(s.status.PID), nil
	}
	if action == "state" {
		if s.active {
			return "active", nil
		}
		return "inactive", nil
	}
	return "", nil
}
func (s *fakeSystem) Run(_ context.Context, account Account, _ string, args []string, env map[string]string, emit Emit) (json.RawMessage, error) {
	if account != s.account || env["HOME"] == "" || env["SHELL"] == "" {
		return nil, errors.New("wrong service identity")
	}
	s.calls = append(s.calls, args[0])
	if args[0] == "login" {
		if s.active {
			return nil, errors.New("authorized under running service")
		}
		if s.loginError != nil {
			return nil, s.loginError
		}
		s.status = Status{MachineID: "00000000-0000-4000-8000-000000000001", Authorized: true, Account: &installation.Account{ServerURL: "http://server.test", ServerID: "00000000-0000-4000-8000-000000000002", UserID: "00000000-0000-4000-8000-000000000003"}}
		if emit != nil {
			emit(Event{"event": "authorize", "userCode": "ABCD", "verificationUri": "http://server.test/device"})
		}
	}
	if args[0] == "logout" {
		if s.active {
			return nil, errors.New("revocation under running service")
		}
		s.status.Authorized = false
	}
	if s.afterCommand != nil {
		s.afterCommand(args[0])
	}
	data, err := json.Marshal(s.status)
	return data, err
}

func deploymentFixture(t *testing.T) (*Manager, *fakeSystem) {
	t.Helper()
	root := t.TempDir()
	// 模拟系统安装目录的管理员权限，即使容器的 umask 为 0000。
	if err := os.Chmod(root, 0700); err != nil {
		t.Fatal(err)
	}
	program := filepath.Join(root, "download")
	if err := os.WriteFile(program, []byte("runtime fixture"), 0755); err != nil {
		t.Fatal(err)
	}
	engine, license := []byte("engine fixture"), []byte("license fixture")
	var compressed bytes.Buffer
	gz := gzip.NewWriter(&compressed)
	_, _ = gz.Write(engine)
	_ = gz.Close()
	digest := func(data []byte) string { hash := sha256.Sum256(data); return hex.EncodeToString(hash[:]) }
	meta, _ := json.Marshal(bundledengine.Info{Schema: 1, Version: "26.1019.7", RuntimeRevision: "runtime", EngineRevision: "engine", OS: runtime.GOOS, Arch: runtime.GOARCH, EngineSize: int64(len(engine)), EngineSHA256: digest(engine), LicenseSHA256: digest(license)})
	bundle, err := bundledengine.Parse(meta, compressed.Bytes(), license)
	if err != nil {
		t.Fatal(err)
	}
	account := Account{Name: "developer", UID: os.Geteuid(), GID: os.Getegid(), Home: filepath.Join(root, "home"), Shell: "/bin/bash"}
	if account.UID == 0 {
		account.UID = 1001
	}
	if account.GID == 0 {
		account.GID = 1001
	}
	system := &fakeSystem{account: account}
	m := &Manager{Bundle: bundle, Executable: program, System: system, OnlineTimeout: 10 * time.Millisecond, Paths: Paths{Program: filepath.Join(root, "program"), Config: filepath.Join(root, "config"), State: filepath.Join(root, "state"), Unit: filepath.Join(root, "service.unit"), Link: filepath.Join(root, "command")}}
	system.unit = m.Paths.Unit
	return m, system
}

func TestSetupAuthorizationAndIdempotence(t *testing.T) {
	m, system := deploymentFixture(t)
	options := Options{Target: Target{Server: "http://server.test"}}
	if err := m.Setup(context.Background(), options); err != nil {
		t.Fatal(err)
	}
	joined := strings.Join(system.calls, ",")
	if strings.Index(joined, "login") > strings.Index(joined, "start") || !system.active {
		t.Fatal("service started before login", joined)
	}
	record, err := m.readRecord()
	if err != nil || record == nil || record.Pending != nil || record.Target.UserID == "" || record.Active == nil {
		t.Fatal(record, err)
	}
	if data, err := os.ReadFile(m.Paths.Unit); err != nil || !bytes.Contains(data, []byte("KillMode=mixed")) || bytes.Contains(data, []byte("User=root")) {
		t.Fatal("wrong unit", err)
	}
	system.calls = nil
	if err := m.Setup(context.Background(), options); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(strings.Join(system.calls, ","), "login") {
		t.Fatal("repeat setup reauthorized")
	}
	if err := m.Setup(context.Background(), Options{Target: Target{Server: "http://other.test"}}); !errors.Is(err, ErrConflict) {
		t.Fatal("changed account binding", err)
	}
	if err := os.WriteFile(m.Executable, []byte("new runtime fixture"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := m.Setup(context.Background(), options); !errors.Is(err, ErrBusy) {
		t.Fatal("upgraded running service", err)
	}
}

func TestAuthorizationFailureCanResumeWithoutStarting(t *testing.T) {
	m, system := deploymentFixture(t)
	system.loginError = errors.New("access_denied")
	options := Options{Target: Target{Server: "http://server.test"}}
	if err := m.Setup(context.Background(), options); err == nil {
		t.Fatal("accepted failed authorization")
	}
	if system.active {
		t.Fatal("started after authorization failure")
	}
	record, err := m.readRecord()
	if err != nil || record == nil || record.Pending == nil {
		t.Fatal("lost installation record", err)
	}
	if err := os.WriteFile(filepath.Join(m.Paths.State, "identity-marker"), []byte("preserved"), 0600); err != nil {
		t.Fatal(err)
	}
	system.loginError = nil
	if err := m.Setup(context.Background(), options); err != nil {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(filepath.Join(m.Paths.State, "identity-marker")); err != nil || string(data) != "preserved" {
		t.Fatal("recreated state root", err)
	}
}

func TestInstallOnlyAndUnknownEntrypoints(t *testing.T) {
	m, system := deploymentFixture(t)
	if err := m.Setup(context.Background(), Options{InstallOnly: true}); err != nil {
		t.Fatal(err)
	}
	if system.active || strings.Contains(strings.Join(system.calls, ","), "login") {
		t.Fatal("preinstall generated credentials")
	}
	entries, _ := os.ReadDir(m.Paths.State)
	if len(entries) != 0 {
		t.Fatal("preinstall generated identity")
	}
	if err := m.Setup(context.Background(), Options{InstallOnly: true}); !errors.Is(err, ErrConflict) {
		t.Fatal("preinstall overwrote installation", err)
	}
	other, _ := deploymentFixture(t)
	if err := os.WriteFile(other.Paths.Unit, []byte("unrelated service"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := other.Setup(context.Background(), Options{InstallOnly: true}); !errors.Is(err, ErrConflict) {
		t.Fatal("adopted unrelated service", err)
	}
}

func TestRetainedDataCannotBeDowngraded(t *testing.T) {
	m, system := deploymentFixture(t)
	options := Options{Target: Target{Server: "http://server.test"}}
	if err := m.Setup(context.Background(), options); err != nil {
		t.Fatal(err)
	}
	system.active, system.status.Running, system.status.Busy = false, false, false
	m.Bundle.Info.Version = "26.1018.1"
	if err := m.Setup(context.Background(), options); !errors.Is(err, ErrDowngrade) {
		t.Fatal("accepted an unverified storage downgrade", err)
	}
	record, err := m.readRecord()
	if err != nil || record.Active.Version != "26.1019.7" || record.Pending != nil {
		t.Fatal("downgrade changed installation", err)
	}
}

func TestSetupRetainsPendingUntilServiceReload(t *testing.T) {
	m, system := deploymentFixture(t)
	system.serviceFailure = map[string]int{"daemon-reload": 1}
	options := Options{Target: Target{Server: "http://server.test"}}
	if err := m.Setup(t.Context(), options); err == nil {
		t.Fatal("expected reload failure")
	}
	if record, err := m.readRecord(); err != nil || record.Active != nil || record.Pending == nil {
		t.Fatal("committed an un-reloaded install", record, err)
	}
	system.calls = nil
	if err := m.Setup(t.Context(), options); err != nil {
		t.Fatal(err)
	}
	calls := strings.Join(system.calls, ",")
	if strings.Contains(calls, "login") || !strings.Contains(calls, "daemon-reload") || !system.active {
		t.Fatal("setup did not resume its accepted authorization", calls)
	}
}

func TestSetupAcceptsNewPackageAfterInterruptedFirstInstall(t *testing.T) {
	m, system := deploymentFixture(t)
	options := Options{Target: Target{Server: "http://server.test"}}
	m.Bundle.Info.Version = "26.1020.1"
	system.serviceFailure = map[string]int{"daemon-reload": 1}
	if err := m.Setup(t.Context(), options); err == nil {
		t.Fatal("expected reload failure")
	}
	before, _ := m.readRecord()
	if before.Active != nil || before.Pending == nil {
		t.Fatal("wrong first-install checkpoint", before)
	}
	linkBefore, _ := os.Readlink(m.Paths.Link)
	if linkBefore != m.binary(*before.Pending) {
		t.Fatal("expected pending entrypoint")
	}
	m.Bundle.Info.Version = "26.1021.1"
	if err := os.WriteFile(m.Executable, []byte("new installer fixture"), 0755); err != nil {
		t.Fatal(err)
	}
	system.calls = nil
	if err := m.Setup(t.Context(), options); err != nil {
		t.Fatal("new installer cannot recover", err)
	}
	after, err := m.Installed(t.Context())
	if err != nil || after.Pending != nil || after.Active.Version != "26.1021.1" || !system.active {
		t.Fatal("first install was not completed", after, err)
	}
	if strings.Contains(strings.Join(system.calls, ","), "login") {
		t.Fatal("repeated saved authorization")
	}
}
