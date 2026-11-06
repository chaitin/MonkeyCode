// [INPUT]: Real temporary Git repositories, nested directories and worktrees.
// [OUTPUT]: Verifies read-only branch lookup, environment isolation and graceful absence.
// [POS]: Conversation workspace metadata regression.
// [PROTOCOL]: Update this header and check guidelines.md when changing.
package workspace

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func branchGit(t *testing.T, cwd string, args ...string) {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("Git unavailable")
	}
	command := exec.Command("git", append([]string{"-c", "core.hooksPath=", "-C", cwd}, args...)...)
	if output, err := command.CombinedOutput(); err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, output)
	}
}

func TestCurrentBranchNestedAndReadOnly(t *testing.T) {
	cwd := t.TempDir()
	branchGit(t, cwd, "init", "--initial-branch=codex/status-bar")
	nested := filepath.Join(cwd, "mobile", "src")
	if err := os.MkdirAll(nested, 0700); err != nil {
		t.Fatal(err)
	}
	head := filepath.Join(cwd, ".git", "HEAD")
	before, err := os.ReadFile(head)
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("GIT_DIR", filepath.Join(t.TempDir(), "missing"))
	if got := CurrentBranch(nested); got != "codex/status-bar" {
		t.Fatalf("nested branch: %q", got)
	}
	after, err := os.ReadFile(head)
	if err != nil || string(after) != string(before) {
		t.Fatalf("HEAD changed: %q, %v", after, err)
	}
	if _, err := os.Stat(filepath.Join(cwd, ".git", "index")); !os.IsNotExist(err) {
		t.Fatalf("index unexpectedly created: %v", err)
	}
}

func TestCurrentBranchWorktreeAndDetachedHead(t *testing.T) {
	cwd := t.TempDir()
	branchGit(t, cwd, "init", "--initial-branch=main")
	branchGit(t, cwd, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", "fixture")
	linked := filepath.Join(t.TempDir(), "linked")
	branchGit(t, cwd, "worktree", "add", "-b", "codex/linked", linked)
	if got := CurrentBranch(linked); got != "codex/linked" {
		t.Fatalf("worktree branch: %q", got)
	}
	branchGit(t, linked, "checkout", "--detach")
	if got := CurrentBranch(linked); got != "" {
		t.Fatalf("detached HEAD: %q", got)
	}
	if git, branch := GitMetadata(linked); !git || branch != "" {
		t.Fatalf("detached repository metadata: %v %q", git, branch)
	}
}

func TestCurrentBranchNonRepositoryAndMissingGit(t *testing.T) {
	if git, branch := GitMetadata(t.TempDir()); git || branch != "" {
		t.Fatalf("non-repository metadata: %v %q", git, branch)
	}
	if got := CurrentBranch(t.TempDir()); got != "" {
		t.Fatalf("non-repository: %q", got)
	}
	t.Setenv("PATH", t.TempDir())
	if got := CurrentBranch(t.TempDir()); got != "" {
		t.Fatalf("missing Git: %q", got)
	}
}
