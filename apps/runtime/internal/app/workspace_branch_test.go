// [INPUT]: Real remote ACP workspace reads and Git repositories.
// [OUTPUT]: Verifies branch metadata, location identity and existing files/read gates.
// [POS]: Read-only session/workspace extension for conversation headers.
// [PROTOCOL]: Update this header and check guidelines.md when changing.
package app

import (
	"encoding/json"
	"os/exec"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
)

func TestSessionWorkspaceBranchReadOnlyAndPermissionGated(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("Git unavailable")
	}
	for _, filesRead := range []bool{true, false} {
		t.Run(map[bool]string{true: "read", false: "denied"}[filesRead], func(t *testing.T) {
			scopes := []string{access.SessionRead, access.SessionControl}
			if filesRead {
				scopes = append(scopes, access.FilesRead)
			}
			a, _, wire, id := uploadApp(t, scopes...)
			cwd := a.WorkspaceCwd(id)
			if filesRead {
				reply := uploadRPC(t, wire, "_monkeyai/session/workspace", map[string]any{"sessionId": id})
				var plain struct {
					Git    bool    `json:"git"`
					Branch *string `json:"branch"`
				}
				if reply.Error != nil {
					t.Fatal(reply.Error)
				}
				if err := json.Unmarshal(reply.Result, &plain); err != nil || plain.Git || plain.Branch != nil {
					t.Fatalf("plain directory: %s %v", reply.Result, err)
				}
			}
			command := exec.Command("git", "-C", cwd, "init", "--initial-branch=codex/mobile-status")
			if output, err := command.CombinedOutput(); err != nil {
				t.Fatalf("git init: %v\n%s", err, output)
			}
			reply := uploadRPC(t, wire, "_monkeyai/session/workspace", map[string]any{"sessionId": id})
			if !filesRead {
				if reply.Error == nil {
					t.Fatal("files/read permission required")
				}
				return
			}
			if reply.Error != nil {
				t.Fatal(reply.Error)
			}
			var result struct {
				Cwd                string  `json:"cwd"`
				Branch             *string `json:"branch"`
				ProjectID          string  `json:"projectId"`
				IsDefaultWorkspace bool    `json:"isDefaultWorkspace"`
				Git                bool    `json:"git"`
			}
			if err := json.Unmarshal(reply.Result, &result); err != nil {
				t.Fatal(err)
			}
			if result.Cwd != cwd || result.Branch == nil || *result.Branch != "codex/mobile-status" || result.ProjectID != "" || !result.IsDefaultWorkspace || !result.Git {
				t.Fatalf("workspace: %s", reply.Result)
			}
		})
	}
}

func TestSessionWorkspaceDistinguishesProjectFromSelectedDirectory(t *testing.T) {
	a, _, wire, _ := uploadApp(t, access.SessionRead, access.SessionControl, access.FilesRead)
	project, err := store.CreateProject(a.opts.ProfileDir, "Product plans", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for _, attached := range []bool{true, false} {
		meta := map[string]any{"operationId": uuid.NewString(), "model": "fixture"}
		if attached {
			meta["projectId"] = project.ID
		}
		created := uploadRPC(t, wire, "session/new", map[string]any{"cwd": project.Cwd, "_meta": meta})
		if created.Error != nil {
			t.Fatal(created.Error)
		}
		var session struct {
			ID string `json:"sessionId"`
		}
		if err := json.Unmarshal(created.Result, &session); err != nil {
			t.Fatal(err)
		}
		reply := uploadRPC(t, wire, "_monkeyai/session/workspace", map[string]any{"sessionId": session.ID})
		if reply.Error != nil {
			t.Fatal(reply.Error)
		}
		var location struct {
			ProjectID   string `json:"projectId"`
			ProjectName string `json:"projectName"`
			Default     bool   `json:"isDefaultWorkspace"`
		}
		if err := json.Unmarshal(reply.Result, &location); err != nil {
			t.Fatal(err)
		}
		if location.Default {
			t.Fatal("selected directory was reported as an independent workspace")
		}
		if attached && (location.ProjectID != project.ID || location.ProjectName != project.Name) {
			t.Fatalf("project identity: %s", reply.Result)
		}
		if !attached && (location.ProjectID != "" || location.ProjectName != "") {
			t.Fatalf("directory was inferred to be a project: %s", reply.Result)
		}
	}
}
