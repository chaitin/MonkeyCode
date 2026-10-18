// [INPUT]: 依赖真实 TLS/yamux、文件 grant、两条 ACP 连接和执行端文件读取计数。
// [OUTPUT]: 验证下载读端停止消费时，控制查询与变更继续响应；取消下载释放该读取。
// [POS]: 控制与数据隔离的中转回归；不将本机耗时当作生产网络延迟指标。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package remote_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/filegrant"
)

func TestUnreadDownloadDoesNotBlockTwoControlConnections(t *testing.T) {
	f := endpointSetupLease(t, true, 600)
	root := filepath.Join(f.profile, "workspace")
	if err := os.MkdirAll(root, 0700); err != nil {
		t.Fatal(err)
	}
	file, err := os.Create(filepath.Join(root, "large.bin"))
	if err != nil {
		t.Fatal(err)
	}
	err = file.Truncate(64 << 20)
	_ = file.Close()
	if err != nil {
		t.Fatal(err)
	}
	first, second := f.ticket(map[string]any{}), f.ticket(map[string]any{})
	a, b := f.connect(first), f.connect(second)
	rpc(t, a, "initialize", map[string]any{"protocolVersion": 1})
	rpc(t, b, "initialize", map[string]any{"protocolVersion": 1})
	ref := device.FileRef{Identity: f.id, SessionID: f.sessionID, Path: "large.bin"}
	linked := rpc(t, a, "_monkeyai/files/link", map[string]any{"fileRef": ref, "purpose": "download"})
	var link filegrant.Link
	if linked["error"] != nil || json.Unmarshal(linked["result"], &link) != nil {
		t.Fatalf("file link: %s", linked["error"])
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, link.URL, nil)
	if err != nil {
		t.Fatal(err)
	}
	response, err := f.http.Client().Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("download: %d", response.StatusCode)
	}
	// 不消费正文，使真实 HTTP/TLS/TCP 与 yamux 的发送预算逐步填满。
	until := time.Now().Add(2 * time.Second)
	var maximum time.Duration
	checks := 0
	for time.Now().Before(until) || checks < 10 {
		started := time.Now()
		renamed := rpc(t, a, "_monkeyai/session/rename", map[string]any{"sessionId": f.sessionID, "title": "control remains available"})
		listed := rpc(t, b, "session/list", map[string]any{})
		elapsed := time.Since(started)
		if elapsed > maximum {
			maximum = elapsed
		}
		if renamed["error"] != nil || listed["error"] != nil || !bytes.Contains(listed["result"], []byte("control remains available")) {
			t.Fatal("blocked download prevented control query or mutation")
		}
		if elapsed > 2*time.Second {
			t.Fatalf("local control response exceeded liveness budget: %v", elapsed)
		}
		checks++
		time.Sleep(25 * time.Millisecond)
	}
	if f.fileReads.Load() != 1 {
		t.Fatal("download was not still blocked during the control checks")
	}
	cancel()
	_ = response.Body.Close()
	deadline := time.Now().Add(3 * time.Second)
	for f.fileReads.Load() != 0 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if f.fileReads.Load() != 0 {
		t.Fatal("cancelled download did not release the execution-side read")
	}
	if rpc(t, a, "session/list", map[string]any{})["error"] != nil || rpc(t, b, "session/list", map[string]any{})["error"] != nil {
		t.Fatal("closing a data request closed an ACP connection")
	}
	t.Logf("%d query/mutation pairs while download was blocked; maximum local duration %v", checks, maximum)
}
