// [INPUT]: 依赖真实访问上下文、ACP 路由、目录与项目存储。
// [OUTPUT]: 验证目录浏览及创建权限、能力声明，以及新路径用于真实项目和会话创建。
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
		create  bool
		scopes  []string
	}{
		{"write", true, true, []string{access.SessionRead, access.SessionControl, access.FilesRead, access.FilesWrite}},
		{"control", true, false, []string{access.SessionRead, access.SessionControl, access.FilesRead}},
		{"observer", false, false, []string{access.SessionRead, access.FilesRead, access.FilesWrite}},
		{"no-files", false, false, []string{access.SessionRead, access.SessionControl, access.FilesWrite}},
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
			if scenario.allowed {
				var support struct {
					CanCreate bool `json:"canCreate"`
				}
				if err := json.Unmarshal(capabilities.AgentCapabilities.Meta["directories"], &support); err != nil || support.CanCreate != scenario.create {
					t.Fatalf("wrong creation capability: %s %v", initialized.Result, err)
				}
			}
			root := t.TempDir()
			child := filepath.Join(root, "target-project")
			created := wire.call(t, "_monkeyai/directories/create", map[string]any{"path": root, "name": "target-project"})
			if scenario.create {
				var result struct {
					workspace.DirectoryCreated
					Target device.Identity `json:"target"`
				}
				if created.Error != nil {
					t.Fatalf("create: %#v", created.Error)
				}
				if err := json.Unmarshal(created.Result, &result); err != nil || result.Path != child || result.Target != auth.Authority().Identity() {
					t.Fatalf("wrong created directory: %s %v", created.Result, err)
				}
				duplicate := wire.call(t, "_monkeyai/directories/create", map[string]any{"path": root, "name": "target-project"})
				if duplicate.Error == nil {
					t.Fatal("duplicate create succeeded")
				}
			} else {
				if created.Error == nil {
					t.Fatal("created a directory without all required permissions")
				}
				if _, err := os.Stat(child); !os.IsNotExist(err) {
					t.Fatalf("denied create wrote a directory: %v", err)
				}
				if err := os.Mkdir(child, 0700); err != nil {
					t.Fatal(err)
				}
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
			created = uploadRPC(t, wire, "session/new", map[string]any{"cwd": page.Entries[0].Path, "_meta": map[string]any{"operationId": uuid.NewString(), "model": "fixture"}})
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
