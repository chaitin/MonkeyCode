import type { CanvasNode, CanvasOperation } from '@monkeyai/protocol'
import { workspaceRelativePath } from '@/shared/workspace-path'

export function canvasOperationNodeIds(operation: CanvasOperation): string[] {
  return operation.type === 'node.batch' ? operation.operations.flatMap(canvasOperationNodeIds) : [operation.type === 'node.create' ? operation.node.id : operation.nodeId]
}

/** 文件编辑工具不经过画布 Provider，只根据实际写入路径关联 HTML，不使用当前选区。 */
export function agentHtmlNodeIds(nodes: CanvasNode[], calls: Record<string, { name?: string; status: string; input?: unknown }>, cwd: string, designPath: string): string[] {
  const paths: string[] = []
  for (const call of Object.values(calls)) {
    if (call.status !== 'in_progress') continue
    const name = call.name?.split('__').at(-1)
    const input = call.input
    if ((name === 'Write' || name === 'Edit') && input && typeof input === 'object' && 'file_path' in input && typeof input.file_path === 'string') paths.push(input.file_path)
    if (name === 'apply_patch') {
      const patch = typeof input === 'string' ? input : input && typeof input === 'object' && 'patch' in input && typeof input.patch === 'string' ? input.patch : ''
      paths.push(...[...patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)].map(match => match[1]!))
    }
  }
  const relativePaths = paths.map(path => workspaceRelativePath(path, cwd)).filter((path): path is string => path !== null)
  return nodes.filter(node => {
    if (node.type !== 'html') return false
    const entry = workspaceRelativePath(`${designPath}/${node.entry}`, cwd)
    if (!entry) return false
    const folder = entry.slice(0, entry.lastIndexOf('/') + 1)
    return relativePaths.some(path => path === entry || folder && path.startsWith(folder))
  }).map(node => node.id)
}
