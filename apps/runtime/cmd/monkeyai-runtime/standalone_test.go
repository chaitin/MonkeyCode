// [INPUT]: 依赖真实子进程、设备码 HTTP 替身、Go 中转替身和磁盘会话。
// [OUTPUT]: 支持测试入口及真实发行程序的进程夹具，验证独立执行端以设备权限登录和发布、在线及离线目录保留已发布版本、读取旧会话和设备计划、重启身份与进程互斥。
// [POS]: 独立命令的端到端回归；使用产品握手和 ACP，不代表真实服务端已验收。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/installation"
	"github.com/chaitin/MonkeyAI/runtime/internal/relayfixture"
	"github.com/chaitin/MonkeyAI/runtime/internal/remote"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/coder/websocket"
	"github.com/google/uuid"
)

const childProcessEnv = "MONKEYAI_STANDALONE_TEST_PROCESS"

func TestStandaloneCommandProcess(t *testing.T) {
	if os.Getenv(childProcessEnv) != "1" {
		return
	}
	for index, arg := range os.Args {
		if arg == "--" {
			os.Args = append([]string{"monkeyai-runtime"}, os.Args[index+1:]...)
			main()
			os.Exit(0)
		}
	}
	os.Exit(2)
}

type runtimeChild struct {
	cmd    *exec.Cmd
	events chan map[string]json.RawMessage
	done   chan struct{}
	err    error
	logs   string
}

func startRuntimeChild(t *testing.T, args ...string) *runtimeChild {
	t.Helper()
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(executable, append([]string{"-test.run=^TestStandaloneCommandProcess$", "--"}, args...)...)
	cmd.Env = append(os.Environ(), childProcessEnv+"=1", "MONKEYAI_PROFILE_DIR=/ignored-desktop-profile")
	return observeRuntimeChild(t, cmd)
}

func observeRuntimeChild(t *testing.T, cmd *exec.Cmd) *runtimeChild {
	t.Helper()
	// stdin 保持 nil，相当于 /dev/null；不模拟一个持续存活的 Desktop 宿主。
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	logFile, err := os.CreateTemp(t.TempDir(), "runtime-stderr-")
	if err != nil {
		t.Fatal(err)
	}
	cmd.Stderr = logFile
	c := &runtimeChild{cmd: cmd, events: make(chan map[string]json.RawMessage, 32), done: make(chan struct{}), logs: logFile.Name()}
	if err := cmd.Start(); err != nil {
		logFile.Close()
		t.Fatal(err)
	}
	scanned := make(chan struct{})
	go func() {
		defer close(scanned)
		defer close(c.events)
		scanner := bufio.NewScanner(stdout)
		for scanner.Scan() {
			var event map[string]json.RawMessage
			if json.Unmarshal(scanner.Bytes(), &event) == nil {
				c.events <- event
			}
		}
	}()
	go func() {
		<-scanned
		c.err = cmd.Wait()
		logFile.Close()
		close(c.done)
	}()
	t.Cleanup(func() {
		select {
		case <-c.done:
		default:
			_ = cmd.Process.Kill()
			<-c.done
		}
		if t.Failed() {
			logs, _ := os.ReadFile(c.logs)
			t.Logf("child %v stderr:\n%s", cmd.Args, logs)
		}
	})
	return c
}

func (c *runtimeChild) event(t *testing.T, kind string) map[string]json.RawMessage {
	t.Helper()
	timer := time.NewTimer(15 * time.Second)
	defer timer.Stop()
	for {
		select {
		case event, ok := <-c.events:
			if !ok {
				logs, _ := os.ReadFile(c.logs)
				t.Fatalf("child stopped before %s: %s", kind, logs)
			}
			if string(event["event"]) == `"`+kind+`"` {
				return event
			}
			if string(event["event"]) == `"error"` {
				t.Fatalf("child returned error before %s: %s", kind, event["reason"])
			}
		case <-timer.C:
			logs, _ := os.ReadFile(c.logs)
			t.Fatalf("waiting for %s: %s", kind, logs)
		}
	}
}

func (c *runtimeChild) wait(t *testing.T, success bool) {
	t.Helper()
	select {
	case <-c.done:
		if (c.err == nil) != success {
			logs, _ := os.ReadFile(c.logs)
			t.Fatalf("child exit %v: %s", c.err, logs)
		}
	case <-time.After(15 * time.Second):
		t.Fatal("child did not exit")
	}
}

func (c *runtimeChild) stop(t *testing.T) {
	t.Helper()
	if runtime.GOOS == "windows" {
		_ = c.cmd.Process.Kill()
		c.wait(t, false)
		return
	}
	if err := c.cmd.Process.Signal(os.Interrupt); err != nil {
		t.Fatal(err)
	}
	c.wait(t, true)
}

type standaloneFixture struct {
	http                      *httptest.Server
	relay                     *relayfixture.Server
	serverID, userID, grantID string
	publisher, controller     string
	mu                        sync.Mutex
	machine, publicKey, scope string
	badClient                 bool
	revoked                   []string
	beforeHTTP                func(http.ResponseWriter, *http.Request) bool
}

func newStandaloneFixture(t *testing.T, extraScopes ...string) *standaloneFixture {
	t.Helper()
	f := &standaloneFixture{serverID: uuid.NewString(), userID: uuid.NewString(), grantID: uuid.NewString(),
		publisher: strings.Repeat("p", 32), controller: strings.Repeat("c", 32)}
	var err error
	f.relay, err = relayfixture.New(relayfixture.Config{ServerID: f.serverID, AdminToken: strings.Repeat("a", 32), Grants: []relayfixture.Grant{
		{Token: f.publisher, ID: f.grantID, UserID: f.userID, Scopes: []string{"device:bind", "device:publish"}},
		{Token: f.controller, ID: uuid.NewString(), UserID: f.userID, Scopes: append([]string{"device:connect", "session:read", "session:control"}, extraScopes...)},
	}})
	if err != nil {
		t.Fatal(err)
	}
	f.http = httptest.NewServer(http.HandlerFunc(f.serveHTTP))
	f.relay.SetPublicURL(f.http.URL)
	t.Cleanup(func() { f.relay.Close(); f.http.Close() })
	return f
}

func (f *standaloneFixture) serveHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	before := f.beforeHTTP
	f.mu.Unlock()
	if before != nil && before(w, r) {
		return
	}
	switch r.URL.Path {
	case "/.well-known/oauth-authorization-server":
		recorder := httptest.NewRecorder()
		f.relay.ServeHTTP(recorder, r)
		var metadata map[string]any
		_ = json.Unmarshal(recorder.Body.Bytes(), &metadata)
		base := "http://" + r.Host
		metadata["device_authorization_endpoint"] = base + "/oauth/device/authorization"
		metadata["token_endpoint"] = base + "/oauth/token"
		metadata["revocation_endpoint"] = base + "/oauth/revoke"
		metadata["grant_types_supported"] = []string{"urn:ietf:params:oauth:grant-type:device_code", "refresh_token"}
		metadata["scopes_supported"] = []string{"device:bind", "device:publish"}
		features := metadata["monkeyai_runtime"].(map[string]any)["features"].(map[string]any)
		features["runtime_relay"], features["device_grant"], features["desktop_managed"] = true, true, false
		_ = json.NewEncoder(w).Encode(metadata)
	case "/oauth/device/authorization", "/oauth/token", "/oauth/revoke":
		_ = r.ParseForm()
		f.mu.Lock()
		defer f.mu.Unlock()
		f.badClient = f.badClient || r.Form.Get("client_id") != identity.RuntimeClientID
		switch r.URL.Path {
		case "/oauth/device/authorization":
			f.machine, f.publicKey, f.scope = r.Form.Get("machine_id"), r.Form.Get("execution_public_key"), r.Form.Get("scope")
			_ = json.NewEncoder(w).Encode(map[string]any{"device_code": strings.Repeat("secret-device-", 3),
				"user_code": "TEST-1234", "verification_uri": "http://" + r.Host + "/device", "expires_in": 60, "interval": 1})
		case "/oauth/token":
			_ = json.NewEncoder(w).Encode(map[string]any{"access_token": f.publisher, "refresh_token": "secret-refresh",
				"token_type": "Bearer", "expires_in": 3600, "server_id": f.serverID, "machine_id": f.machine, "grant_id": f.grantID, "scope": f.scope})
		case "/oauth/revoke":
			f.revoked = append(f.revoked, r.Form.Get("token"))
			_, _ = w.Write([]byte("{}"))
		}
	case "/api/v1/me":
		_ = json.NewEncoder(w).Encode(map[string]string{"id": f.userID, "name": "Fixture user"})
	default:
		if f.executionHTTP(w, r) {
			return
		}
		f.relay.ServeHTTP(w, r)
	}
}

func TestStandaloneLoginServeRestartAndLogout(t *testing.T) {
	f := newStandaloneFixture(t, "files:read")
	planID := uuid.NewString()
	root := filepath.Join(t.TempDir(), "standalone")
	login := startRuntimeChild(t, "login", "--device-code", "--state-dir", root, "--server", f.http.URL, "--name", "独立测试设备")
	authorize := login.event(t, "authorize")
	encoded, _ := json.Marshal(authorize)
	if bytes.Contains(encoded, []byte("secret-device")) || string(authorize["userCode"]) != `"TEST-1234"` {
		t.Fatalf("public authorization event: %s", encoded)
	}
	login.event(t, "done")
	login.wait(t, true)
	i, err := installation.Read(root)
	if err != nil {
		t.Fatal(err)
	}
	account, err := i.ActiveAccount()
	if err != nil {
		t.Fatal(err)
	}
	f.mu.Lock()
	machine, publicKey := f.machine, f.publicKey
	f.mu.Unlock()
	state, err := remote.LoadStoredState(standaloneState(i, account))
	if err != nil || state == nil {
		t.Fatalf("stored device: %v", err)
	}
	snapshot, err := state.Snapshot()
	if err != nil || snapshot.PublicKey != publicKey || i.MachineID != machine || !snapshot.Enabled {
		t.Fatalf("device code and publish identity differ: %v", err)
	}
	if _, err := os.Stat(filepath.Join(i.DataDir(account), identity.CredentialsFile)); !os.IsNotExist(err) {
		t.Fatal("OAuth credential written into execution data")
	}
	disk, err := store.NewStore(i.DataDir(account), nil)
	if err != nil {
		t.Fatal(err)
	}
	sessionID := uuid.NewString()
	title := "独立安装的持久会话"
	if _, err := disk.Create(&store.SessionInfo{ID: sessionID, Title: &title, Cwd: filepath.Join(i.DataDir(account), "workspace"),
		Mode: "auto", Status: "idle", CreatedAt: time.Now().UTC().Format(time.RFC3339Nano), UpdatedAt: time.Now().UTC().Format(time.RFC3339Nano)}); err != nil {
		t.Fatal(err)
	}
	disk.FlushAll()
	executable, _ := os.Executable()
	if actual := os.Getenv("MONKEYAI_STANDALONE_ENGINE_BIN"); actual != "" {
		executable = actual
	}
	for attempt := 0; attempt < 2; attempt++ {
		child := startRuntimeChild(t, "serve", "--state-dir", root, "--engine-bin", executable)
		ready := child.event(t, "ready")
		var version string
		if err := json.Unmarshal(ready["version"], &version); err != nil || version == "" {
			t.Fatal("missing standalone build version", ready)
		}
		child.waitOnline(t)
		status := startRuntimeChild(t, "status", "--state-dir", root)
		current := status.event(t, "status")
		status.wait(t, true)
		if string(current["running"]) != "true" || !bytes.Contains(current["remote"], []byte(`"phase":"online"`)) {
			t.Fatalf("online status: %s", current)
		}
		if got := f.waitDeviceStatus(t, i.MachineID, "online"); got != version {
			t.Fatalf("online directory version %q, want %q", got, version)
		}
		sessionID = f.readRemoteSession(t, i.MachineID, sessionID)
		f.checkRemoteSchedule(t, i.MachineID, planID, attempt == 0)
		other := startRuntimeChild(t, "serve", "--state-dir", root, "--engine-bin", executable)
		if event := other.event(t, "error"); string(event["reason"]) != `"installation_busy"` {
			t.Fatalf("second process: %s", event)
		}
		other.wait(t, false)
		logout := startRuntimeChild(t, "logout", "--state-dir", root)
		if event := logout.event(t, "error"); string(event["reason"]) != `"installation_busy"` {
			t.Fatalf("logout while running: %s", event)
		}
		logout.wait(t, false)
		child.stop(t)
		if got := f.waitDeviceStatus(t, i.MachineID, "offline"); got != version {
			t.Fatalf("offline directory version %q, want %q", got, version)
		}
		stopped := startRuntimeChild(t, "status", "--state-dir", root)
		if event := stopped.event(t, "status"); string(event["running"]) != "false" {
			t.Fatalf("stopped runtime reported online: %s", event)
		}
		stopped.wait(t, true)
	}
	credentials, err := i.Credentials(account)
	if err != nil || credentials.GatewayKey == nil || credentials.GatewayKey.APIKey != "fixture-gateway" {
		t.Fatal("runtime gateway key was not persisted in its separate credential directory")
	}
	logout := startRuntimeChild(t, "logout", "--state-dir", root)
	logout.event(t, "done")
	logout.wait(t, true)
	if _, err := i.Credentials(account); err == nil {
		t.Fatal("logout retained runtime authorization")
	}
	after, err := installation.Read(root)
	if err != nil || after.MachineID != machine || after.PublicKey() != publicKey {
		t.Fatal("logout deleted installation identity")
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.badClient || len(f.revoked) < 2 {
		t.Fatalf("OAuth client or revocation mismatch: bad=%v revoked=%d", f.badClient, len(f.revoked))
	}
}

func (child *runtimeChild) waitOnline(t *testing.T) {
	t.Helper()
	for {
		event := child.event(t, "remote")
		var status remote.ServiceStatus
		_ = json.Unmarshal(event["status"], &status)
		if status.Phase == "error" {
			t.Fatalf("publication failed: %s", status.Reason)
		}
		if status.Phase == "online" {
			break
		}
	}
}

func (f *standaloneFixture) waitDeviceStatus(t *testing.T, machine, status string) string {
	t.Helper()
	return f.waitDeviceStatusWithin(t, machine, status, 5*time.Second)
}

func (f *standaloneFixture) waitDeviceStatusWithin(t *testing.T, machine, status string, timeout time.Duration) string {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), timeout)
	defer cancel()
	ticker := time.NewTicker(20 * time.Millisecond)
	defer ticker.Stop()
	for {
		request, _ := http.NewRequestWithContext(ctx, http.MethodGet, f.http.URL+"/api/v1/endpoints?capability=execute&page=1&page_size=100", nil)
		request.Header.Set("Authorization", "Bearer "+f.controller)
		response, err := f.http.Client().Do(request)
		if err != nil {
			t.Fatal(err)
		}
		var directory struct {
			Items []struct {
				Machine        string `json:"machine_id"`
				Mode           string `json:"deployment_mode"`
				RuntimeVersion string `json:"runtime_version"`
				Status         string `json:"status"`
			} `json:"items"`
		}
		err = json.NewDecoder(response.Body).Decode(&directory)
		response.Body.Close()
		if err != nil || response.StatusCode != http.StatusOK || len(directory.Items) != 1 {
			t.Fatalf("device directory: %d %v", response.StatusCode, err)
		}
		item := directory.Items[0]
		if item.Machine != machine || item.Mode != remote.Standalone {
			t.Fatalf("published another target or mode: %+v", item)
		}
		if item.Status == status {
			return item.RuntimeVersion
		}
		select {
		case <-ctx.Done():
			t.Fatalf("device status remained %s, expected %s", item.Status, status)
		case <-ticker.C:
		}
	}
}

type workspaceTicket struct {
	Base  string `json:"http_base"`
	Token string `json:"ticket"`
}

func (f *standaloneFixture) dialWorkspace(t *testing.T, ctx context.Context, machine string) (*websocket.Conn, workspaceTicket) {
	t.Helper()
	request, _ := http.NewRequestWithContext(ctx, http.MethodPost, f.http.URL+"/api/v1/endpoints/"+machine+"/connections", strings.NewReader("{}"))
	request.Header.Set("Authorization", "Bearer "+f.controller)
	response, err := f.http.Client().Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	var ticket workspaceTicket
	if response.StatusCode != http.StatusOK || json.NewDecoder(response.Body).Decode(&ticket) != nil {
		t.Fatalf("connection ticket: %d", response.StatusCode)
	}
	ws, _, err := websocket.Dial(ctx, strings.Replace(ticket.Base, "http", "ws", 1)+"acp",
		&websocket.DialOptions{Subprotocols: []string{"monkeyai.v1", "monkeyai.token." + ticket.Token}})
	if err != nil {
		t.Fatal(err)
	}
	return ws, ticket
}

func (f *standaloneFixture) readRemoteSession(t *testing.T, machine, session string) string {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	ws, ticket := f.dialWorkspace(t, ctx, machine)
	defer ws.CloseNow()
	for index, method := range []string{"initialize", "session/list"} {
		data, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": index + 1, "method": method, "params": map[string]any{"protocolVersion": 1}})
		if err := ws.Write(ctx, websocket.MessageText, data); err != nil {
			t.Fatal(err)
		}
		for {
			_, reply, err := ws.Read(ctx)
			if err != nil {
				t.Fatal(err)
			}
			var message map[string]json.RawMessage
			if json.Unmarshal(reply, &message) != nil {
				t.Fatal("invalid ACP message")
			}
			if message["id"] == nil {
				continue
			}
			if message["error"] != nil {
				t.Fatalf("%s: %s", method, message["error"])
			}
			if method == "session/list" && !bytes.Contains(message["result"], []byte(session)) {
				t.Fatalf("remote list lost stored session: %s", message["result"])
			}
			break
		}
	}
	// 移除歧义：本断言确实经过服务器中转，不使用本机 HTTP token。
	if !strings.Contains(ticket.Base, "/proxy/") {
		t.Fatal("test did not use the proxy")
	}
	if os.Getenv("MONKEYAI_STANDALONE_ENGINE_BIN") != "" {
		return executeStandaloneTurn(t, ws)
	}
	return session
}
