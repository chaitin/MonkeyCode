// [INPUT]: 依赖真实中转、runtime 文件签发和 Desktop TypeScript 文件读取器。
// [OUTPUT]: 验证 Desktop 经设备代理读取中文特殊路径；轮换 ticket 后原 grant 可用，另一连接被拒绝。
// [POS]: MONKEYAI_TEST_FILE_CLIENT 指向 Node 夹具时执行的跨语言消费验收。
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

	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/filegrant"
)

func TestDesktopFileConsumerThroughRealRelay(t *testing.T) {
	script := os.Getenv("MONKEYAI_TEST_FILE_CLIENT")
	if script == "" {
		t.Skip("set MONKEYAI_TEST_FILE_CLIENT to the Desktop file reader fixture")
	}
	f := endpointSetupFiles(t, true)
	root := filepath.Join(f.profile, "workspace")
	if err := os.MkdirAll(root, 0700); err != nil {
		t.Fatal(err)
	}
	content := "来自执行设备的正文，控制端不读取同名本机路径。"
	path := "报告 100% #.txt"
	if err := os.WriteFile(filepath.Join(root, path), []byte(content), 0600); err != nil {
		t.Fatal(err)
	}
	ticket := f.ticket(map[string]any{})
	ws := f.connect(ticket)
	ref := device.FileRef{Identity: f.id, SessionID: f.sessionID, Path: path}
	links := map[string]filegrant.Link{}
	for _, purpose := range []string{filegrant.Resource, filegrant.Download} {
		reply := rpc(t, ws, "_monkeyai/files/link", map[string]any{"fileRef": ref, "purpose": purpose})
		if reply["error"] != nil {
			t.Fatal(string(reply["error"]))
		}
		var link filegrant.Link
		if err := json.Unmarshal(reply["result"], &link); err != nil {
			t.Fatal(err)
		}
		links[purpose] = link
	}
	renewed := f.ticket(map[string]any{"connection_id": ticket.ID})
	if renewed.ID != ticket.ID || renewed.Token == ticket.Token {
		t.Fatal("ticket did not rotate within the original connection")
	}
	other := f.ticket(map[string]any{})
	directory := t.TempDir()
	ca := filepath.Join(directory, "test-ca.pem")
	if err := os.WriteFile(ca, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: f.http.Certificate().Raw}), 0600); err != nil {
		t.Fatal(err)
	}
	input, _ := json.Marshal(map[string]any{"target": f.id, "origin": f.http.URL, "httpBase": renewed.Base, "ticket": renewed.Token, "otherTicket": other.Token, "preview": links[filegrant.Resource], "download": links[filegrant.Download], "destination": filepath.Join(directory, "saved.txt")})
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	command := exec.CommandContext(ctx, "node", script)
	command.Env = append(os.Environ(), "NODE_EXTRA_CA_CERTS="+ca)
	command.Stdin = bytes.NewReader(input)
	var output, diagnostics bytes.Buffer
	command.Stdout, command.Stderr = &output, &diagnostics
	if err := command.Run(); err != nil {
		t.Fatalf("Desktop file reader: %v\n%s", err, diagnostics.String())
	}
	var result struct {
		Preview struct {
			Kind    string `json:"kind"`
			Path    string `json:"path"`
			Content string `json:"content"`
		} `json:"preview"`
		Saved       string `json:"saved"`
		Staged      string `json:"staged"`
		Asset       string `json:"asset"`
		Fingerprint string `json:"fingerprint"`
	}
	if err := json.Unmarshal(output.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if result.Preview.Kind != "text" || result.Preview.Path != path || result.Preview.Content != content || result.Saved != content || result.Staged != content || result.Asset != content || result.Fingerprint == "" {
		t.Fatalf("consumer content differs: %+v", result)
	}
}
