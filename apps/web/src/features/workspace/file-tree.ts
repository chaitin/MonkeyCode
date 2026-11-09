/**
 * [INPUT]: 依赖工作区路径规则及文件选择契约。
 * [OUTPUT]: 将分页目录、搜索结果和改动文件折叠成目录树；保留文件引用，不用展示路径替代读取路径。
 * [POS]: 文件工作区的纯数据层；FilesPane 负责交互，读取由 useWorkspaceFiles 执行。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { FileSelection } from './store'
import { workspaceRelativePath } from './workspace-path'

export interface TreeEntry {
  path: string
  kind: 'file' | 'directory' | 'symlink'
  file?: FileSelection
  operation?: string
  staged?: boolean
}
export interface FileTreeNode extends TreeEntry {
  name: string
  children: FileTreeNode[]
}

export function fileTreePath(path: string, cwd: string): string {
  return (workspaceRelativePath(path, cwd) ?? path).replaceAll('\\', '/')
}

export function fileAncestors(path: string): string[] {
  const parts = path.split('/')
  return parts.slice(0, -1).map((_, index) => parts.slice(0, index + 1).join('/')).filter(Boolean)
}

export function buildFileTree(entries: TreeEntry[]): FileTreeNode[] {
  const nodes = new Map<string, FileTreeNode>()
  const root: FileTreeNode[] = []
  function add(entry: TreeEntry): FileTreeNode {
    const existing = nodes.get(entry.path)
    if (existing) { Object.assign(existing, entry); return existing }
    const node: FileTreeNode = { ...entry, name: entry.path.split('/').at(-1) || entry.path, children: [] }
    nodes.set(entry.path, node)
    const parent = fileAncestors(entry.path).at(-1)
    if (parent) add({ path: parent, kind: 'directory' }).children.push(node)
    else root.push(node)
    return node
  }
  entries.forEach(add)
  function sort(children: FileTreeNode[]) {
    children.sort((a, b) => Number(b.kind === 'directory') - Number(a.kind === 'directory') || a.name.localeCompare(b.name, undefined, { numeric: true }))
    children.forEach(node => sort(node.children))
  }
  sort(root)
  return root
}
