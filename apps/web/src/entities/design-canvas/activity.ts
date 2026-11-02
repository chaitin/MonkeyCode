/**
 * [INPUT]: 依赖画布操作、节点、工具调用与工作区路径转换。
 * [OUTPUT]: 提供操作涉及的节点 ID、正在写入的 HTML 节点 ID，以及 Agent 是否正在实际创建或修改画布。
 * [POS]: 画布活动的纯映射；只依据实际操作和文件路径，不推断选区。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { CanvasNode, CanvasOperation } from '@monkeyai/protocol'
import { workspaceRelativePath } from '@/shared/workspace-path'

export function canvasOperationNodeIds(operation: CanvasOperation): string[] {
  return operation.type === 'node.batch' ? operation.operations.flatMap(canvasOperationNodeIds) : [operation.type === 'node.create' ? operation.node.id : operation.nodeId]
}

const CANVAS_WRITE_TOOLS = new Set([
  'canvas_create_html', 'canvas_create_text', 'canvas_create_image', 'canvas_create_video',
  'canvas_add_artifact_asset', 'canvas_commit_html', 'canvas_compose_media_project',
  'canvas_create_layer_group', 'canvas_group_story_assets', 'canvas_update_node', 'canvas_delete_node',
])

/** 读取、导出和风格等待不算写入；已完成的快速调用也可能尚未被页面看见。 */
export function agentWritesCanvas(nodes: CanvasNode[], calls: Record<string, { name?: string; status: string; input?: unknown }>, cwd: string, designPath: string): boolean {
  return Object.values(calls).some(call => {
    if (call.status !== 'in_progress' && call.status !== 'completed') return false
    const name = call.name?.split('__').at(-1) ?? ''
    const input = call.input && typeof call.input === 'object' ? call.input as Record<string, unknown> : {}
    if (CANVAS_WRITE_TOOLS.has(name)) return true
    if (name === 'canvas_production') return typeof input.action === 'string' && input.action !== 'read'
    if (name === 'canvas_capture_preview') return Array.isArray(input.include_node_ids) && input.include_node_ids.length > 0
    if (['media_generate_image', 'media_edit_image', 'media_generate_video'].includes(name)) return nodes.some(node => node.id === input.anchor_node_id)
    return agentHtmlNodeIds(nodes, { call: { ...call, status: 'in_progress' } }, cwd, designPath).length > 0
  })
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
