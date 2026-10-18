// [INPUT]: 依赖真实访问上下文、ACP 路由、目录与项目存储。
// [OUTPUT]: 验证目录权限，以及所选路径用于真实项目和会话创建。
// [POS]: 远程目录入口的应用回归；目录枚举不创建会话。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/chaitin/MonkeyAI/runtime/internal/workspace"
	"github.com/google/uuid"
)

func TestRemoteDirectorySelectionAndProjectCreation(t *testing.T) {
	for _, scenario := range []struct {
		name    string
		allowed bool
		scopes  []string
	}{
		{"control", true, []string{access.SessionRead, access.SessionControl, access.FilesRead}},
		{"observer", false, []string{access.SessionRead, access.FilesRead}},
		{"no-files", false, []string{access.SessionRead, access.SessionControl}},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			a, auth, gate := operationAppWithScopes(t, false, scenario.scopes...)
			a.registerSessionReads()
			a.registerDirectories()
			wire := newRemoteTestTransport()
			conn, err := a.ConnectRemote(context.Background(), wire, auth)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(conn.Close)
			initialized := wire.call(t, "initialize", map[string]any{"protocolVersion": 1})
			var capabilities struct {
				AgentCapabilities struct {
					Meta map[string]json.RawMessage `json:"_meta"`
				} `json:"agentCapabilities"`
			}
			if err := json.Unmarshal(initialized.Result, &capabilities); err != nil {
				t.Fatal(err)
			}
			if _, present := capabilities.AgentCapabilities.Meta["directories"]; present != scenario.allowed {
				t.Fatalf("wrong directory capability: %s", initialized.Result)
			}
			root := t.TempDir()
			child := filepath.Join(root, "target-project")
			if err := os.Mkdir(child, 0700); err != nil {
				t.Fatal(err)
			}
			reply := wire.call(t, "_monkeyai/directories/list", map[string]any{"path": root})
			if !scenario.allowed {
				if reply.Error == nil {
					t.Fatal("observer enumerated execution directories")
				}
				return
			}
			if reply.Error != nil {
				t.Fatalf("browse: %#v", reply.Error)
			}
			var page struct {
				workspace.DirectoryPage
				Target device.Identity `json:"target"`
			}
			if err := json.Unmarshal(reply.Result, &page); err != nil {
				t.Fatal(err)
			}
			if page.Target != auth.Authority().Identity() || len(page.Entries) != 1 || page.Entries[0].Path != child {
				t.Fatalf("wrong target directory: %+v", page)
			}
			reply = wire.call(t, "_monkeyai/projects/create", map[string]any{"name": "remote-project", "cwd": page.Entries[0].Path})
			if reply.Error != nil {
				t.Fatalf("project: %#v", reply.Error)
			}
			projects, err := store.Projects(a.opts.ProfileDir)
			expected, resolveErr := filepath.EvalSymlinks(child)
			if err != nil || resolveErr != nil || len(projects) != 1 || projects[0].Cwd != expected {
				t.Fatalf("project used another path: %+v %v", projects, err)
			}
			if len(a.store.List()) != 0 {
				t.Fatal("browsing created a session")
			}
			if err := os.WriteFile(gate, nil, 0600); err != nil {
				t.Fatal(err)
			}
			created := uploadRPC(t, wire, "session/new", map[string]any{"cwd": page.Entries[0].Path, "_meta": map[string]any{"operationId": uuid.NewString(), "model": "fixture"}})
			if created.Error != nil {
				t.Fatalf("session: %#v", created.Error)
			}
			var result struct {
				SessionID string `json:"sessionId"`
			}
			if err := json.Unmarshal(created.Result, &result); err != nil {
				t.Fatal(err)
			}
			info, err := a.store.Get(result.SessionID)
			if err != nil || info == nil {
				t.Fatalf("session missing: %v", err)
			}
			resolved, err := filepath.EvalSymlinks(info.Cwd)
			if err != nil || resolved != expected {
				t.Fatalf("session uses wrong workspace: %q %v", info.Cwd, err)
			}
		})
	}
}
