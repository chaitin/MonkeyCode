// [INPUT]: 依赖真实 ACP、访问身份、历史存储和 HTTP 状态读取。
// [OUTPUT]: 验证只读权限可读状态详情，文件引用保留设备身份且读取不广播。
// [POS]: 状态详情的应用接线回归，执行状态字段不进入异步详情响应。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"path/filepath"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func TestStateDetailsHTTPPreservesFileIdentityWithoutControlState(t *testing.T) {
	a, auth, _ := operationAppWithScopes(t, false, access.SessionRead)
	a.registerSessionReads()
	root := t.TempDir()
	if _, err := a.store.Create(&store.SessionInfo{ID: "state-session", Cwd: root, Mode: "auto", Status: "running", ExecutionID: "execution", Files: []store.FileChange{{Path: filepath.Join(root, "a.txt"), Operation: "created"}}}); err != nil {
		t.Fatal(err)
	}
	wire := newRemoteTestTransport()
	conn, err := a.ConnectRemote(context.Background(), wire, auth)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(conn.Close)
	fileProjectionRPC(t, wire, "initialize", map[string]any{"protocolVersion": 1, "clientCapabilities": map[string]any{"_meta": map[string]any{"stateHTTP": true}}})
	if !a.clients.StateHTTP(conn) {
		t.Fatal("remote state transport not negotiated")
	}
	body, _ := json.Marshal(map[string]any{"method": "_monkeyai/session/state/get", "params": map[string]any{"sessionId": "state-session"}})
	w := readSessionHTTP(a, auth, string(body))
	if w.Code != http.StatusOK || bytes.Contains(w.Body.Bytes(), []byte(`"executionId"`)) || bytes.Contains(w.Body.Bytes(), []byte(`"status":"running"`)) {
		t.Fatalf("state details: %d %.300s", w.Code, w.Body.String())
	}
	refs := projectedRefs(t, w.Body.Bytes())
	if len(refs) != 1 || refs[0].Identity != auth.Authority().Identity() || refs[0].SessionID != "state-session" || refs[0].Path != "a.txt" {
		t.Fatal("state file lost identity")
	}
	select {
	case <-wire.out:
		t.Fatal("detail read broadcast a state event")
	default:
	}
	local := newRemoteTestTransport()
	localConn := a.Connect(context.Background(), local, true)
	t.Cleanup(localConn.Close)
	fileProjectionRPC(t, local, "initialize", map[string]any{"clientCapabilities": map[string]any{"_meta": map[string]any{"stateHTTP": true}}})
	if a.clients.StateHTTP(localConn) {
		t.Fatal("local connection enabled remote state format")
	}
}
