// [INPUT]: 实际远程 ACP 连接、文件读取权限、会话工作目录。
// [OUTPUT]: 验证文件引用批量协议、设备归属、权限门禁与参数预算。
// [POS]: workspace/resolve 的应用接线回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/workspace"
)

func TestWorkspaceReferencesRemote(t *testing.T) {
	for _, allowed := range []bool{true, false} {
		t.Run(map[bool]string{true: "read", false: "denied"}[allowed], func(t *testing.T) {
			scopes := []string{access.SessionRead, access.SessionControl}
			if allowed {
				scopes = append(scopes, access.FilesRead)
			}
			a, auth, wire, id := uploadApp(t, scopes...)
			a.registerWorkspace()
			_ = wire.Close()
			wire = newRemoteTestTransport()
			conn, err := a.ConnectRemote(context.Background(), wire, auth)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(conn.Close)
			if err := os.WriteFile(filepath.Join(a.WorkspaceCwd(id), "answer.txt"), []byte("answer"), 0600); err != nil {
				t.Fatal(err)
			}
			reply := uploadRPC(t, wire, "_monkeyai/workspace/resolve", map[string]any{"sessionId": id, "paths": []string{"answer.txt", ".", "../outside", "missing.txt"}})
			if !allowed {
				if reply.Error == nil {
					t.Fatal("files/read permission required")
				}
				if data, ok := reply.Error.Data.(map[string]any); !ok || data["reason"] != "permission_denied" {
					t.Fatalf("permission error: %+v", reply.Error)
				}
				return
			}
			if reply.Error != nil {
				t.Fatal(reply.Error)
			}
			var result struct {
				SessionID string `json:"sessionId"`
				Items     []struct {
					workspace.Reference
					FileRef *device.FileRef `json:"fileRef"`
				} `json:"items"`
			}
			if err := json.Unmarshal(reply.Result, &result); err != nil {
				t.Fatal(err)
			}
			if result.SessionID != id || len(result.Items) != 4 {
				t.Fatalf("response: %s", reply.Result)
			}
			ref := result.Items[0].FileRef
			if ref == nil || ref.Identity != auth.Authority().Identity() || ref.SessionID != id || ref.Path != "answer.txt" {
				t.Fatalf("device reference: %+v", ref)
			}
			for i, status := range []string{"resolved", "resolved", "outside", "missing"} {
				if result.Items[i].Status != status {
					t.Fatalf("item %d: %+v", i, result.Items[i])
				}
				if i > 0 && result.Items[i].FileRef != nil {
					t.Fatalf("unexpected file ref at %d", i)
				}
			}
			for _, paths := range [][]string{nil, {""}, {"a\n.txt"}, {strings.Repeat("中", 1400)}, make([]string, workspace.ReferenceBatchMax+1)} {
				bad := uploadRPC(t, wire, "_monkeyai/workspace/resolve", map[string]any{"sessionId": id, "paths": paths})
				if bad.Error == nil || bad.Error.Code != -32602 {
					t.Fatalf("expected invalid params: %+v", bad)
				}
			}
		})
	}
}
