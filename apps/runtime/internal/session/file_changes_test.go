// [INPUT]: 依赖真实存储投影、文件操作通知和远程文件身份投影。
// [OUTPUT]: 验证通知仅含本次操作、历史及重启保留完整清单、失败不伪造改动、远程引用不改持久记录。
// [POS]: 文件变更增量回归，不连接模型或修改真实工作区。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
)

func TestFileChangesNotifyOnlyCompletedToolAndKeepStoredHistory(t *testing.T) {
	for _, tc := range []struct {
		name    string
		tool    string
		input   map[string]any
		output  string
		isError bool
		count   int
	}{
		{"write", "Write", map[string]any{"file_path": "new.md", "content": "new"}, "Created new.md", false, 1},
		{"edit", "Edit", map[string]any{"file_path": "new.md", "old_string": "old", "new_string": "new"}, "Replaced 1 occurrence", false, 1},
		{"notebook", "NotebookEdit", map[string]any{"notebook_path": "new.ipynb"}, "Updated notebook", false, 1},
		{"patch-move", "apply_patch", map[string]any{"patch": "*** Begin Patch\n*** Update File: old.md\n*** Move to: new.md\n@@\n-old\n+new\n*** End Patch"}, "Done!", false, 2},
		{"failed", "Edit", map[string]any{"file_path": "new.md"}, "missing old string", true, 0},
		{"error-output", "Write", map[string]any{"file_path": "new.md"}, "Error: permission denied", false, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			root, cwd := t.TempDir(), t.TempDir()
			disk, err := store.NewStore(root, nil)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(disk.FlushAll)
			history := make([]store.FileChange, 1000)
			for i := range history {
				history[i] = store.FileChange{Path: filepath.Join(cwd, fmt.Sprintf("history-%04d.md", i)), Operation: "updated", ToolCallID: "previous", MessageID: "previous"}
			}
			now := time.Now().UTC().Format(time.RFC3339Nano)
			if _, err := disk.Create(&store.SessionInfo{ID: "s", Cwd: cwd, Mode: "auto", Status: "running", CreatedAt: now, UpdatedAt: now, Files: history}); err != nil {
				t.Fatal(err)
			}
			info, _ := disk.Live("s")
			s := &LiveSession{stored: info}
			registry := NewRegistry(nil)
			client, wire := testClient(t, registry, nil)
			registry.Watch("s", client)
			manager := &Manager{deps: Deps{Store: disk, Clients: registry}}
			record := func(direction, method string, params map[string]any) {
				t.Helper()
				raw, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
				var err error
				s.lastEvent, err = disk.Record("s", store.EventInput{Direction: direction, Message: raw})
				if err != nil {
					t.Fatal(err)
				}
				s.stored, err = disk.Live("s")
				if err != nil {
					t.Fatal(err)
				}
			}
			record("out", "session/sendMessage", map[string]any{"session_id": "s", "message": "更新文件"})
			record("in", "event/stream", map[string]any{"session_id": "s", "type": "tool_call", "data": map[string]any{"id": "current", "name": tc.tool, "input": tc.input}})
			record("in", "event/stream", map[string]any{"session_id": "s", "type": "tool_result", "tool_call_id": "current", "data": map[string]any{"content": tc.output, "is_error": tc.isError}})
			status := "completed"
			if tc.isError {
				status = "failed"
			}
			manager.notifyClient(s, Update{"sessionUpdate": "tool_call_update", "toolCallId": "current", "name": tc.tool, "status": status}, nil, false, nil)
			var frame jsonrpc.Message
			select {
			case raw := <-wire.outgoing:
				if len(raw) > 4096 || json.Unmarshal(raw, &frame) != nil || frame.Method != "session/update" {
					t.Fatalf("file notification expanded with old history: %.200s", raw)
				}
			case <-time.After(time.Second):
				t.Fatal("missing notification")
			}
			var payload map[string]any
			if err := json.Unmarshal(frame.Params, &payload); err != nil {
				t.Fatal(err)
			}
			meta := payload["_meta"].(map[string]any)
			if _, ok := meta["files"]; ok {
				t.Fatal("sent the full session file list")
			}
			if _, ok := meta["messageFiles"]; ok {
				t.Fatal("sent the full reply file list")
			}
			changes, _ := meta["fileChanges"].([]any)
			if len(changes) != tc.count {
				t.Fatalf("wrong file delta: %+v", meta)
			}
			for _, value := range changes {
				change := value.(map[string]any)
				if change["toolCallId"] != "current" || change["messageId"] != meta["messageId"] {
					t.Fatalf("wrong tool or reply identity: %+v", change)
				}
				if _, err := disk.FileTool("s", change["path"].(string), "current", change["messageId"].(string)); err != nil {
					t.Fatalf("file change lookup stopped working: %v", err)
				}
			}
			page, err := disk.Page("s", store.PageOptions{})
			if err != nil || len(page.Session.Files) != len(history)+tc.count {
				t.Fatalf("history lost the complete file list: %v", err)
			}
			disk.FlushAll()
			restarted, err := store.NewStore(root, nil)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(restarted.FlushAll)
			saved, err := restarted.Get("s")
			if err != nil || !reflect.DeepEqual(saved.Files, page.Session.Files) {
				t.Fatalf("restart lost file summaries: %v", err)
			}
		})
	}
}

func TestFileChangesRemoteProjectionLeavesSourceUntouched(t *testing.T) {
	cwd := t.TempDir()
	path := filepath.Join(cwd, "result.md")
	if err := os.WriteFile(path, []byte("result"), 0o600); err != nil {
		t.Fatal(err)
	}
	changes := []store.FileChange{{Path: path, Operation: "created", ToolCallID: "write", MessageID: "reply"}}
	meta := map[string]any{"fileChanges": changes}
	before, _ := json.Marshal(meta)
	identity := device.Identity{ServerID: uuid.NewString(), UserID: uuid.NewString(), MachineID: uuid.NewString()}
	projector := &fileProjection{identity: identity, sessionID: "s", cwd: cwd}
	projected := projector.metadata(meta)["fileChanges"].([]clientFileChange)
	if len(projected) != 1 || projected[0].FileRef == nil || projected[0].FileRef.Identity != identity || projected[0].FileRef.Path != "result.md" {
		t.Fatalf("remote file delta lost its device identity: %+v", projected)
	}
	after, _ := json.Marshal(meta)
	if !bytes.Equal(before, after) {
		t.Fatal("outbound projection changed the stored delta")
	}
}
