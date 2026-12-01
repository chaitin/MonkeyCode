// [INPUT]: Runtime-owned checkout parent and authorized source directory.
// [OUTPUT]: Independent checkout at the current commit, without copying dirty files.
// [POS]: Workspace preparation for chat branches.
package workspace

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
)

// Remove only a clean checkout directly under the managed root. Never force removal.
func DiscardUnusedChatWorktree(src, cwd, parent string) {
	rel, err := filepath.Rel(parent, cwd)
	if err != nil || !filepath.IsLocal(rel) {
		return
	}
	name := strings.Split(rel, string(filepath.Separator))[0]
	if !strings.HasPrefix(name, "chat-") {
		return
	}
	root := filepath.Join(parent, name)
	if CurrentBranch(root) != "chat/"+name {
		return
	}
	r, err := Git(src, []string{"worktree", "remove", "--", root}, 4096)
	if err == nil && r.Code == 0 {
		_, _ = Git(src, []string{"branch", "-d", "--", "chat/" + name}, 4096)
	}
}

func NewChatWorktree(cwd, parent string) (string, error) {
	return prepareChatWorktree(cwd, parent, false)
}
func CheckChatWorktree(cwd string) error { _, err := prepareChatWorktree(cwd, "", true); return err }
func prepareChatWorktree(cwd, parent string, checkOnly bool) (string, error) {
	query := func(args ...string) (string, error) {
		r, err := Git(cwd, args, 65536)
		if err != nil {
			return "", err
		}
		if r.Code != 0 || r.Truncated {
			return "", errors.New("chat_worktree_unavailable")
		}
		return strings.TrimSuffix(strings.TrimSuffix(r.Output, "\n"), "\r"), nil
	}
	top, err := query("rev-parse", "--show-toplevel")
	if err != nil {
		return "", err
	}
	top, err = filepath.EvalSymlinks(top)
	if err != nil {
		return "", err
	}
	cwd, err = filepath.EvalSymlinks(cwd)
	if err != nil {
		return "", err
	}
	rel, err := filepath.Rel(top, cwd)
	if err != nil || (rel != "." && !filepath.IsLocal(rel)) {
		return "", errors.New("invalid_worktree_cwd")
	}
	head, err := query("rev-parse", "--verify", "HEAD^{commit}")
	if err != nil {
		return "", err
	}
	if rel != "." {
		kind, err := query("cat-file", "-t", head+":"+filepath.ToSlash(rel))
		if err != nil || kind != "tree" {
			return "", errors.New("worktree_subdirectory_not_committed")
		}
	}
	// Do not run checkout filters implicitly while opening a chat.
	cfg, err := query("config", "--name-only", "--list")
	if err != nil {
		return "", err
	}
	filters := map[string]bool{}
	var overrides []string
	for _, k := range strings.Split(cfg, "\n") {
		if strings.HasPrefix(k, "filter.") && (strings.HasSuffix(k, ".smudge") || strings.HasSuffix(k, ".process")) {
			driver := k[:strings.LastIndexByte(k, '.')]
			name := strings.TrimPrefix(driver, "filter.")
			if !filters[name] {
				filters[name] = true
				overrides = append(overrides, "-c", driver+".process=", "-c", driver+".smudge=", "-c", driver+".required=false")
			}
		}
	}
	if len(filters) > 0 {
		if err := checkChatCheckoutFilters(top, head, filters); err != nil {
			return "", err
		}
	}
	if checkOnly {
		return "", nil
	}
	if !filepath.IsAbs(parent) {
		return "", errors.New("invalid_worktree_parent")
	}
	dir, err := os.MkdirTemp(parent, "chat-")
	if err != nil {
		return "", err
	}
	branch := "chat/" + filepath.Base(dir)
	r, err := RunGit(cwd, []string{"worktree", "add", "-b", branch, "--", dir, head}, 65536, overrides)
	if err != nil || r.Code != 0 {
		_ = os.Remove(dir)
		if err != nil {
			return "", err
		}
		return "", errors.New("worktree_create_failed")
	}
	return filepath.Join(dir, rel), nil
}

// Use a private index of the selected commit. Neither unstaged nor staged
// .gitattributes in the source checkout describe what the child will check out.
func checkChatCheckoutFilters(top, head string, drivers map[string]bool) error {
	dir, err := os.MkdirTemp("", "chat-attr-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	idx := filepath.Join(dir, "index")
	run := func(input string, args ...string) (string, error) {
		r, err := runGitIndex(top, args, 32<<20, nil, idx, input)
		if err != nil {
			return "", err
		}
		if r.Code != 0 || r.Truncated {
			return "", errors.New("worktree_attribute_check_failed")
		}
		return r.Output, nil
	}
	if _, err = run("", "read-tree", head); err != nil {
		return err
	}
	paths, err := run("", "ls-files", "--cached", "-z")
	if err != nil || paths == "" {
		return err
	}
	attrs, err := run(paths, "check-attr", "--cached", "-z", "--stdin", "filter")
	if err != nil {
		return err
	}
	fields := strings.Split(strings.TrimSuffix(attrs, "\x00"), "\x00")
	if len(fields) != 3*strings.Count(paths, "\x00") {
		return errors.New("worktree_attribute_check_failed")
	}
	for i := 2; i < len(fields); i += 3 {
		if drivers[fields[i]] {
			return errors.New("worktree_checkout_filter_unsupported")
		}
	}
	return nil
}
