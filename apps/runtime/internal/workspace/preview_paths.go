// [INPUT]: 会话工作区、执行设备临时目录及文件引用。
// [OUTPUT]: 为只读预览选择受限根目录，临时引用保持设备文件协议的相对路径格式。
// [POS]: 仅扩展预览范围，不扩大目录浏览、搜索或写入范围。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package workspace

import (
	"net/url"
	"os"
	"path/filepath"
	"strings"
)

const temporaryPrefix = "@temporary/"

type temporaryRoot struct{ alias, real string }

func temporaryRoots() []temporaryRoot {
	dirs := []string{os.TempDir()}
	if os.PathSeparator == '/' {
		dirs = append(dirs, "/tmp")
	}
	var roots []temporaryRoot
	for _, dir := range dirs {
		alias := filepath.Clean(dir)
		if !filepath.IsAbs(alias) || filepath.Dir(alias) == alias {
			continue
		}
		real, err := filepath.EvalSymlinks(alias)
		if err == nil && filepath.Dir(real) != real {
			roots = append(roots, temporaryRoot{alias, real})
		}
	}
	return roots
}

// PreviewLocation 保留工作区相对引用；临时文件用显式命名空间，不能用 ../ 逃出工作区。
// 根目录编码保留完整来源，子路径仍可用于 HTML 的相对资源及精确远程文件签名。
func PreviewLocation(originalCwd, root, input string) (string, string, error) {
	if strings.HasPrefix(input, temporaryPrefix) {
		parts := strings.SplitN(strings.TrimPrefix(input, temporaryPrefix), "/", 2)
		if len(parts) != 2 {
			return "", "", errInvalidWorkspacePath
		}
		dir, err := url.PathUnescape(parts[0])
		if err != nil || url.PathEscape(dir) != parts[0] {
			return "", "", errInvalidWorkspacePath
		}
		rel := parts[1]
		for _, part := range strings.Split(rel, "/") {
			if part == "" || part == "." || part == ".." || strings.ContainsAny(part, "\\\x00\r\n") {
				return "", "", errInvalidWorkspacePath
			}
		}
		for _, allowed := range temporaryRoots() {
			if dir == allowed.real {
				return dir, filepath.FromSlash(rel), nil
			}
		}
		return "", "", errOutsideWorkspace
	}
	mapped := InputPath(originalCwd, root, input)
	path := mapped
	if !filepath.IsAbs(path) {
		path = filepath.Join(root, path)
	}
	path = filepath.Clean(path)
	if Inside(root, path) {
		rel, _ := filepath.Rel(root, path)
		return root, rel, nil
	}
	// 只有显式绝对路径能选临时根，普通相对路径的边界不变。
	if filepath.IsAbs(mapped) {
		for _, allowed := range temporaryRoots() {
			for _, alias := range []string{allowed.alias, allowed.real} {
				if Inside(alias, path) {
					rel, _ := filepath.Rel(alias, path)
					return allowed.real, rel, nil
				}
			}
		}
	}
	return "", "", errOutsideWorkspace
}

func previewReference(root, selected, relative string) string {
	path := filepath.ToSlash(relative)
	if selected == root {
		return path
	}
	return temporaryPrefix + url.PathEscape(selected) + "/" + path
}
