/**
 * [INPUT]: 依赖会话 meta 的工作目录与搬家记录、当前 profile 目录与本机文件夹状态。
 * [OUTPUT]: 提供普通对话工作目录随数据目录搬家后的修正，以及按事件所在区间把旧绝对路径换算到当前目录。
 * [POS]: 会话存储读取侧的路径修正；只改 meta 与可重建的投影，不改事件日志，也不影响页面传来的路径。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package store

import (
	"path/filepath"
	"strings"
)

// maxRelocations 是保留的搬家记录条数，覆盖多次搬家；再早的路径在历史里极少还会被点到。
const maxRelocations = 8

// relocateDefaultWorkspace：数据目录整体搬家后，普通对话的 <旧 profile>/workspaces/chat-* 换到当前 profile 下的同名目录。
// 项目会话和用户自己选的文件夹不动；当前 profile 下没有同名目录时也不动，交给工作区检查如实报缺失。
// 每次搬家记一条：旧工作目录，以及它作为工作目录时的事件序号区间。区间的终点先空着，加载完成后填成当时的最后序号（store.load）。
func relocateDefaultWorkspace(info *SessionInfo, profileDir string) bool {
	if info.IsDefaultWorkspace == nil || !*info.IsDefaultWorkspace || info.ProjectID != "" || info.Cwd == "" || profileDir == "" {
		return false
	}
	old := filepath.Clean(info.Cwd)
	name := filepath.Base(old)
	if !strings.HasPrefix(name, "chat-") || filepath.Base(filepath.Dir(old)) != "workspaces" {
		return false
	}
	workspaces := filepath.Join(profileDir, "workspaces")
	if fileKey(filepath.Dir(old)) == fileKey(workspaces) {
		return false
	}
	target := filepath.Join(workspaces, name)
	if !FolderAvailable(target) {
		return false
	}
	// 旧目录从上一次搬家之后开始作为工作目录
	var after int64
	if n := len(info.Relocations); n > 0 && info.Relocations[n-1].Until != nil {
		after = *info.Relocations[n-1].Until
	}
	relocations := append(append([]Relocation(nil), info.Relocations...), Relocation{From: old, After: after})
	if len(relocations) > maxRelocations {
		relocations = relocations[len(relocations)-maxRelocations:]
	}
	info.Cwd = target
	info.Relocations = relocations
	return true
}

// relocatedRoots 返回某个序号的事件该按哪些旧工作目录换算：事件发生时工作目录就是那个旧目录，才换到当前目录。
// 搬家后模型照旧路径写到更早位置的文件，事件落在别的区间里，如实保留原路径——文件确实在那里。
func relocatedRoots(info *SessionInfo, seq int64) []string {
	var roots []string
	for _, relocation := range info.Relocations {
		if seq > relocation.After && (relocation.Until == nil || seq <= *relocation.Until) {
			roots = append(roots, relocation.From)
		}
	}
	return roots
}

// relocatedFrom 返回搬家前用过的全部工作目录；按路径找文件改动对应的工具调用时，两种写法都要认得。
func relocatedFrom(info *SessionInfo) []string {
	roots := make([]string, 0, len(info.Relocations))
	for _, relocation := range info.Relocations {
		roots = append(roots, relocation.From)
	}
	return roots
}

// rebasePath 把落在旧工作目录下的绝对路径换到当前工作目录下；相对路径和别处的路径原样返回。
func rebasePath(cwd string, previous []string, path string) string {
	if len(previous) == 0 || !filepath.IsAbs(path) {
		return path
	}
	clean := filepath.Clean(path)
	for _, root := range previous {
		// Windows 上 filepath.Rel 按不区分大小写比较
		rel, err := filepath.Rel(filepath.Clean(root), clean)
		if err != nil || filepath.IsAbs(rel) || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			continue
		}
		if rel == "." {
			return filepath.Clean(cwd)
		}
		return filepath.Join(cwd, rel)
	}
	return path
}
