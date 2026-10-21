// [INPUT]: 会话工作目录和用户界面提取的文件路径候选。
// [OUTPUT]: 规范化的工作区文件引用或明确的不可用原因；无法表示为引用的文件名按项拒绝，不影响同批文件。
// [POS]: 聊天文件引用解析，复用工作区的实际文件系统边界。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package workspace

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

const ReferenceBatchMax = 32
const ReferencePathMax = 4096

type Reference struct {
	Input  string `json:"input"`
	Status string `json:"status"`
	Path   string `json:"path,omitempty"`
	Kind   string `json:"kind,omitempty"`
}

func referenceFailure(err error) string {
	switch {
	case errors.Is(err, errOutsideWorkspace):
		return "outside"
	case errors.Is(err, errWorkspaceSymlink), errors.Is(err, os.ErrPermission):
		return "denied"
	case errors.Is(err, os.ErrNotExist), isNotDir(err):
		return "missing"
	case errors.Is(err, errInvalidWorkspacePath):
		return "invalid"
	default:
		return "unavailable"
	}
}

// ResolveReference uses the execution device's path rules, never a client cwd.
// A successful resolution is only metadata: opening still runs Path again.
func ResolveReference(originalCwd, root, input string) Reference {
	result := Reference{Input: input, Status: "invalid"}
	if input == "" || len(input) > ReferencePathMax || strings.ContainsAny(input, "\x00\r\n") {
		return result
	}
	path := input
	if strings.HasPrefix(strings.ToLower(path), "file:") {
		var err error
		path, err = store.FileURLToPath("file:" + path[5:])
		if err != nil {
			return result
		}
	}
	// Tilde is resolved by the execution device, never by the control computer.
	if strings.HasPrefix(path, "~/") || (os.PathSeparator == '\\' && strings.HasPrefix(path, "~\\")) {
		home, err := os.UserHomeDir()
		if err != nil {
			result.Status = "unavailable"
			return result
		}
		path = filepath.Join(home, path[2:])
	}
	resolved, err := Path(root, InputPath(originalCwd, root, path))
	if err != nil {
		result.Status = referenceFailure(err)
		return result
	}
	info, err := os.Stat(resolved)
	if err != nil {
		result.Status = referenceFailure(err)
		return result
	}
	switch {
	case info.IsDir():
		result.Kind = "directory"
	case info.Mode().IsRegular():
		result.Kind = "file"
	default:
		result.Status = "unsupported"
		return result
	}
	rel, err := filepath.Rel(root, resolved)
	if err != nil {
		result.Status = "unavailable"
		return result
	}
	canonical := filepath.ToSlash(rel)
	// The file-reference protocol uses slash-separated paths on every device.
	// A POSIX filename containing a backslash/control byte or a drive-like prefix
	// cannot be represented; reject this item instead of poisoning the whole batch.
	drive := len(canonical) >= 2 && canonical[1] == ':' && ((canonical[0] >= 'a' && canonical[0] <= 'z') || (canonical[0] >= 'A' && canonical[0] <= 'Z'))
	if !utf8.ValidString(canonical) || strings.Contains(canonical, `\`) || strings.IndexFunc(canonical, func(r rune) bool { return r < 32 || r == 127 }) >= 0 || drive {
		result.Kind = ""
		return result
	}
	result.Status, result.Path = "resolved", canonical
	return result
}
