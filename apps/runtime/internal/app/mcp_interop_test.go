// [INPUT]: 依赖 Node MCP SDK 夹具、实际只读能力代理与已签名访问身份。
// [OUTPUT]: 验证真实 SDK 初始化、调用、SSE 和 DELETE 可穿过会话隔离层。
// [POS]: 跨语言 MCP 互通验收；通过环境变量显式启用 Node 夹具。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/capability"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func TestRemoteCapabilitySDKInterop(t *testing.T) {
	fixture := os.Getenv("MONKEYAI_TEST_MCP_CLIENT")
	if fixture == "" {
		t.Skip("Node MCP interop fixture not requested")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "node", fixture)
	input, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	output, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = cmd.Process.Kill() }()
	reader := bufio.NewReader(output)
	line, err := reader.ReadBytes('\n')
	if err != nil {
		_ = cmd.Wait()
		t.Fatalf("provider start: %v %s", err, stderr.String())
	}
	var provider struct {
		URL    string `json:"url"`
		Bearer string `json:"bearer"`
	}
	if err := json.Unmarshal(line, &provider); err != nil {
		t.Fatal(err)
	}
	a, auth, _ := remoteAppFixture(t, access.SessionRead, access.FilesRead)
	a.store, err = store.NewStore(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.store.Create(&store.SessionInfo{ID: "session", Cwd: t.TempDir(), Status: "created", Mode: "auto"}); err != nil {
		t.Fatal(err)
	}
	owner := a.Connect(context.Background(), newRemoteTestTransport(), false)
	t.Cleanup(owner.Close)
	manifest := &capability.Manifest{SchemaVersion: 1, Kind: "capability", ID: "reader", Version: "1"}
	manifest.Provides.MCP = []capability.MCPServer{{Name: "reader", URL: provider.URL, Headers: map[string]string{"Authorization": "Bearer " + provider.Bearer}, RemoteRead: true, Tools: []string{"read"}}}
	if err := a.capabilityRegistry.Register(manifest, owner); err != nil {
		t.Fatal(err)
	}
	handlers := a.RemoteHandlers()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx, release := auth.Attach(r.Context())
		defer release()
		handlers.Capability(w, r.WithContext(ctx), auth, "reader")
	}))
	defer server.Close()
	if err := json.NewEncoder(input).Encode(map[string]string{"url": server.URL + "/cap/reader/mcp"}); err != nil {
		t.Fatal(err)
	}
	_ = input.Close()
	line, err = reader.ReadBytes('\n')
	waitErr := cmd.Wait()
	if err != nil || waitErr != nil {
		t.Fatalf("MCP interop: %v %v %s", err, waitErr, stderr.String())
	}
	var result struct {
		OK bool `json:"ok"`
	}
	if json.Unmarshal(line, &result) != nil || !result.OK {
		t.Fatalf("interop result: %s", line)
	}
}
