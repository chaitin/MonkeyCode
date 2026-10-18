// [INPUT]: 依赖真实中转、runtime App 和 Desktop 连接票据缓存夹具。
// [OUTPUT]: 验证连续重开复用连接，以及撤销后重新核验并恢复会话读取。
// [POS]: MONKEYAI_TEST_DEVICE_CLIENT 指向 Node 夹具时执行的跨语言生命周期回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package remote_test

import (
	"bytes"
	"context"
	"encoding/json"
	"encoding/pem"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

func TestDesktopReopensDeviceWithoutExhaustingConnections(t *testing.T) {
	runDesktopDeviceClient(t, false)
}

func TestDesktopRevalidatesRevokedConnection(t *testing.T) {
	runDesktopDeviceClient(t, true)
}

func runDesktopDeviceClient(t *testing.T, revalidate bool) {
	t.Helper()
	script := os.Getenv("MONKEYAI_TEST_DEVICE_CLIENT")
	if script == "" {
		t.Skip("set MONKEYAI_TEST_DEVICE_CLIENT to the Desktop connection fixture")
	}
	f := endpointSetupLease(t, false, 60_000)
	ca := filepath.Join(t.TempDir(), "test-ca.pem")
	if err := os.WriteFile(ca, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: f.http.Certificate().Raw}), 0600); err != nil {
		t.Fatal(err)
	}
	input, err := json.Marshal(map[string]any{
		"origin": f.http.URL, "token": f.controller, "admin": f.admin, "sessionId": f.sessionID, "revalidate": revalidate,
		"target": map[string]string{"serverId": f.id.ServerID, "userId": f.id.UserID, "machineId": f.id.MachineID, "transport": "relay", "name": "test-device"},
	})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	command := exec.CommandContext(ctx, "node", script)
	command.Env = append(os.Environ(), "NODE_EXTRA_CA_CERTS="+ca)
	command.Stdin = bytes.NewReader(input)
	if output, err := command.CombinedOutput(); err != nil {
		t.Fatalf("Desktop reopen: %v\n%s", err, output)
	} else {
		t.Log(string(output))
	}
}
