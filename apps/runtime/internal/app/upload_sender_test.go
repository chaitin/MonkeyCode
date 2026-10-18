// [INPUT]: 依赖真实 Desktop TypeScript 发送器、HTTP 上传入口和 ACP 完成请求。
// [OUTPUT]: 验证跨语言分块字节与摘要，以及最终消息附件的完整内容。
// [POS]: 上传互通验收；MONKEYAI_TEST_UPLOAD_SENDER 指向 Node 夹具时执行。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/chaitin/MonkeyAI/runtime/internal/upload"
	"github.com/google/uuid"
)

func TestDesktopSenderInterop(t *testing.T) {
	script := os.Getenv("MONKEYAI_TEST_UPLOAD_SENDER")
	if script == "" {
		t.Skip("set MONKEYAI_TEST_UPLOAD_SENDER to the Desktop sender fixture")
	}
	a, auth, wire, sessionID := uploadApp(t, access.SessionRead, access.SessionControl, access.FilesWrite)
	server := uploadServer(t, a, auth)
	data := make([]byte, 2*(1<<20)+17)
	for i := range data {
		data[i] = byte(i % 251)
	}
	sum := sha256.Sum256(data)
	id := uuid.NewString()
	request := upload.Request{UploadID: id, SessionID: sessionID, Name: "payload.bin", Size: int64(len(data)), SHA256: hex.EncodeToString(sum[:])}
	if reply := uploadRPC(t, wire, "_monkeyai/uploads/create", request); reply.Error != nil {
		t.Fatal(reply.Error)
	}
	file := filepath.Join(t.TempDir(), "controller.bin")
	if err := os.WriteFile(file, data, 0600); err != nil {
		t.Fatal(err)
	}
	config, err := json.Marshal(map[string]any{"profile": t.TempDir(), "file": file, "name": request.Name, "target": auth.Authority().Identity(), "sessionId": sessionID, "uploadId": id, "server": server.URL})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	command := exec.CommandContext(ctx, "node", script)
	command.Stdin = bytes.NewReader(config)
	var output, diagnostics bytes.Buffer
	command.Stdout, command.Stderr = &output, &diagnostics
	if err := command.Run(); err != nil {
		t.Fatalf("Desktop sender: %v\n%s", err, diagnostics.String())
	}
	var result struct {
		Size   int    `json:"size"`
		SHA256 string `json:"sha256"`
		Chunks int    `json:"chunks"`
	}
	if err := json.Unmarshal(output.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if result.Size != len(data) || result.SHA256 != request.SHA256 || result.Chunks != 3 {
		t.Fatalf("sender result: %+v", result)
	}
	complete := map[string]any{"sessionId": sessionID, "uploadId": id, "_meta": map[string]any{"operationId": uuid.NewString()}}
	if reply := uploadRPC(t, wire, "_monkeyai/uploads/complete", complete); reply.Error != nil {
		t.Fatal(reply.Error)
	}
	if _, err := a.store.SetQueue(sessionID, store.SessionQueue{Paused: true, Messages: []store.QueuedMessage{{ID: "existing", Text: "waiting", Attachments: []store.QueuedAttachment{}}}}); err != nil {
		t.Fatal(err)
	}
	input := queueInput(sessionID, "add", uuid.NewString(), uuid.NewString())
	input["text"] = "inspect transferred bytes"
	input["attachments"] = []any{map[string]any{"uploadId": id, "name": request.Name}}
	if reply := uploadRPC(t, wire, "_monkeyai/session/queue", input); reply.Error != nil {
		t.Fatal(reply.Error)
	}
	queue, err := a.store.Queue(sessionID)
	if err != nil || len(queue.Messages) != 2 || len(queue.Messages[1].Attachments) != 1 {
		t.Fatalf("queue: %+v %v", queue, err)
	}
	path := filepath.Join(a.WorkspaceCwd(sessionID), filepath.FromSlash(queue.Messages[1].Attachments[0].Path))
	received, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(received, data) {
		t.Fatalf("received attachment differs: %v", err)
	}
}
