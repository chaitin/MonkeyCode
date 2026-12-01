package workspace

import (
	"os"
	"path/filepath"
	"testing"
)

func TestChatWorktreeStartsAtCommit(t *testing.T) {
	repo := t.TempDir()
	branchGit(t, repo, "init", "--initial-branch=main")
	nested := filepath.Join(repo, "nested")
	if err := os.Mkdir(nested, 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(nested, "color")
	write := func(p, v string) {
		if err := os.WriteFile(p, []byte(v), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write(path, "red")
	branchGit(t, repo, "add", ".")
	branchGit(t, repo, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-m", "fixture")
	write(path, "green")
	write(filepath.Join(nested, "note"), "untracked")
	branchGit(t, repo, "config", "filter.example.smudge", "false")
	if err := CheckChatWorktree(nested); err != nil {
		t.Fatal(err)
	}
	child, err := NewChatWorktree(nested, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(child, "color"))
	if err != nil || string(data) != "red" {
		t.Fatalf("checkout %q: %v", data, err)
	}
	if _, err = os.Stat(filepath.Join(child, "note")); !os.IsNotExist(err) {
		t.Fatal("copied untracked file")
	}
	write(filepath.Join(child, "color"), "blue")
	data, err = os.ReadFile(path)
	if err != nil || string(data) != "green" || CurrentBranch(repo) != "main" {
		t.Fatal("changed source checkout")
	}
	write(filepath.Join(repo, ".gitattributes"), "nested/color filter=example")
	branchGit(t, repo, "add", ".gitattributes")
	branchGit(t, repo, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-m", "filter")
	write(filepath.Join(repo, ".gitattributes"), "")
	branchGit(t, repo, "add", ".gitattributes")
	for _, err := range []error{CheckChatWorktree(nested), func() error { _, err := NewChatWorktree(nested, t.TempDir()); return err }()} {
		if err == nil || err.Error() != "worktree_checkout_filter_unsupported" {
			t.Fatalf("wanted committed filter refusal, got %v", err)
		}
	}
}
