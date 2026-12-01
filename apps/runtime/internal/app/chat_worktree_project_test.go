package app

import (
	"encoding/json"
	"os"
	"os/exec"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
)

func TestChatWorktreeKeepsProjectAndIndependentDirectory(t *testing.T) {
	t.Setenv("MONKEYAI_TEST_CHAT_FORK", "1")
	a, _, wire, _ := uploadApp(t, access.SessionRead, access.SessionControl, access.FilesRead, access.FilesWrite)
	project, err := store.CreateProject(a.opts.ProfileDir, "Felix", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{{"init"}, {"-c", "user.name=test", "-c", "user.email=test@localhost", "commit", "--allow-empty", "-m", "initial"}} {
		if out, err := exec.Command("git", append([]string{"-C", project.Cwd}, args...)...).CombinedOutput(); err != nil {
			t.Fatalf("git: %s %v", out, err)
		}
	}
	create := func(cwd string, meta map[string]any) string {
		t.Helper()
		meta["operationId"] = uuid.NewString()
		reply := uploadRPC(t, wire, "session/new", map[string]any{"cwd": cwd, "_meta": meta})
		if reply.Error != nil {
			t.Fatal(reply.Error)
		}
		var r struct{ SessionID string }
		if err := json.Unmarshal(reply.Result, &r); err != nil {
			t.Fatal(err)
		}
		return r.SessionID
	}
	source := create(project.Cwd, map[string]any{"projectId": project.ID, "model": "fixture"})
	for i, msg := range []string{
		`{"jsonrpc":"2.0","method":"session/sendMessage","params":{"message":"test"}}`,
		`{"jsonrpc":"2.0","method":"event/stream","params":{"type":"model_delta","data":{"text":"reply"}}}`,
		`{"jsonrpc":"2.0","method":"turn/stopped","params":{"stop_reason":"complete","fork_cursor":1}}`,
	} {
		direction := "in"
		if i == 0 {
			direction = "out"
		}
		if _, err := a.store.Record(source, store.EventInput{Direction: direction, Message: []byte(msg)}); err != nil {
			t.Fatal(err)
		}
	}
	page, err := a.store.Page(source, store.PageOptions{})
	if err != nil || len(page.Messages) != 2 {
		t.Fatalf("history: %+v %v", page, err)
	}
	answer := page.Messages[1].ID
	var tree string
	for _, dest := range []string{"worktree", "shared"} {
		child := create("", map[string]any{"chatFork": map[string]any{"source": source, "answer": answer, "destination": dest}})
		info, err := a.store.Get(child)
		if err != nil || info == nil || !info.ChatWorktree || info.ProjectID != project.ID || info.Cwd == project.Cwd || (tree != "" && info.Cwd != tree) {
			t.Fatalf("wrong workspace: %+v %v", info, err)
		}
		tree = info.Cwd
		source = child
	}
	if err := os.Rename(tree, tree+"-moved"); err != nil {
		t.Fatal(err)
	}
	count := len(a.store.List())
	for _, dest := range []string{"shared", "worktree"} {
		reply := uploadRPC(t, wire, "session/new", map[string]any{"cwd": "", "_meta": map[string]any{"operationId": uuid.NewString(), "chatFork": map[string]any{"source": source, "answer": answer, "destination": dest}}})
		if reply.Error == nil {
			t.Fatal("missing worktree accepted")
		}
		data, _ := reply.Error.Data.(map[string]any)
		if data["reason"] != "chat_worktree_missing" || len(a.store.List()) != count {
			t.Fatalf("%s: %+v", dest, reply.Error)
		}
	}
}
