import { createHash } from 'node:crypto'
import { MAX_CANVAS_GROUP_MEMBERS, type CanvasAtomicOperation, type CanvasDocument, type CanvasOperation, type GroupCanvasNode } from '@monkeyai/protocol'
import { CanvasError } from './store.ts'
import { placementNear, placementText, textGridPosition, visiblePlacementSource } from './source-placement.ts'

const GROUP_LABELS = { storyboards: '分镜', characters: '角色图', scenes: '场景图', keyframes: '分镜图', clips: '视频片段' } as const
export interface StoryGroupInput {
  source_node_id: string
  kind: keyof typeof GROUP_LABELS
  node_ids: string[]
  placement_node_id?: string
  segment_id?: string
  segment_title?: string
}

export function storyGroupNodeId(input: Pick<StoryGroupInput, 'source_node_id' | 'kind' | 'segment_id'>) {
  return `story-${createHash('sha256').update(JSON.stringify(input.kind === 'clips' ? [input.source_node_id, input.kind, input.segment_id] : [input.source_node_id, input.kind])).digest('hex').slice(0, 32)}`
}

/** 默认按来源和类别定位；制作内部优先沿用已持久绑定的组，避免局部修订按列表重新编号。 */
export function planStoryGroup(document: CanvasDocument, input: StoryGroupInput, boundGroupId?: string): { group?: GroupCanvasNode; operation?: CanvasOperation; grouped_node_ids: string[]; preserved_node_ids: string[] } {
  const fail = (): never => { throw new CanvasError('invalid_canvas_story_group') }
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['source_node_id', 'kind', 'node_ids', 'placement_node_id', 'segment_id', 'segment_title'].includes(key)) || typeof input.source_node_id !== 'string' || typeof input.kind !== 'string' || !Object.hasOwn(GROUP_LABELS, input.kind) || !Array.isArray(input.node_ids) || !input.node_ids.length && input.kind !== 'clips' || input.node_ids.length > MAX_CANVAS_GROUP_MEMBERS || input.node_ids.some(id => typeof id !== 'string') || new Set(input.node_ids).size !== input.node_ids.length || input.node_ids.includes(input.source_node_id)) return fail()
  if (input.kind === 'clips' ? typeof input.segment_id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(input.segment_id) || input.segment_title !== undefined && (typeof input.segment_title !== 'string' || !input.segment_title.trim() || input.segment_title.length > 100) : input.segment_id !== undefined || input.segment_title !== undefined) return fail()
  const byId = new Map(document.nodes.map(node => [node.id, node]))
  const source = byId.get(input.source_node_id)
  if (source?.type !== 'text') return fail()
  const placement = placementText(document, input.placement_node_id) ?? source
  const visited = new Set<string>()
  let ancestor: typeof placement | undefined = placement
  while (ancestor && ancestor.id !== source.id && !visited.has(ancestor.id)) {
    visited.add(ancestor.id)
    const parent = byId.get(ancestor.sourceNodeId ?? '')
    ancestor = parent?.type === 'text' ? parent : undefined
  }
  // 视频任务引用原分镜的输入快照，分镜的来源链不会改挂到新任务；仅允许已登记的快照用于定位。
  const importedPlacement = input.kind === 'clips' && source.production?.kind === 'video' && source.production.jobs.some(job => job.kind === 'storyboard' && job.inputContent !== undefined && job.nodeId === placement.id)
  if (ancestor?.id !== source.id && !importedPlacement) return fail()
  const nodes = input.node_ids.map(id => {
    const node = byId.get(id)
    if (!node) return fail()
    if (input.kind === 'storyboards') {
      if (node.type !== 'text' || node.textRole !== 'storyboard' || node.sourceNodeId !== source.id) return fail()
    } else if (input.kind === 'clips') {
      if (node.type === 'text') {
        if (node.textRole !== 'storyboard' || node.sourceNodeId !== source.id) return fail()
      } else if ((node.type !== 'video' && node.type !== 'image') || !node.empty && !node.source) return fail()
    } else if (node.type !== 'image' || !node.source || node.empty) return fail()
    return node
  })
  const id = boundGroupId ?? storyGroupNodeId(input)
  const existing = byId.get(id)
  if (existing && existing.type !== 'group') throw new CanvasError('canvas_story_group_conflict')
  const storyboardGroupId = storyGroupNodeId({ source_node_id: source.id, kind: 'storyboards' })
  // 已生成片段可收回系统分镜组中的原文本；手动分组和其他片段的成员仍保留。
  const canGroup = (node: typeof nodes[number]) => !node.groupId || node.groupId === id || input.kind === 'clips' && node.type === 'text' && node.groupId === storyboardGroupId
  const preserved = nodes.filter(node => !canGroup(node))
  const members = nodes.filter(canGroup)
  const added = members.filter(node => node.groupId !== id)
  const result = { grouped_node_ids: members.map(node => node.id), preserved_node_ids: preserved.map(node => node.id) }
  if (!added.length && (existing || input.node_ids.length)) return { ...result, ...(existing ? { group: existing } : {}) }
  const anchor = visiblePlacementSource(document, placement)
  const excluded = new Set(added.map(node => node.id))
  const group: GroupCanvasNode = existing ?? {
    id, type: 'group', title: `${source.title?.trim().slice(0, 100) || '短剧'} · ${input.kind === 'clips' ? input.segment_title?.trim() || GROUP_LABELS.clips : GROUP_LABELS[input.kind]}`,
    ...(['storyboards', 'clips'].includes(input.kind)
      ? textGridPosition(document.nodes.filter(node => !node.groupId && !excluded.has(node.id)), { x: anchor.x, y: anchor.y + anchor.height + 48 }, { width: 300, height: 220 })
      : placementNear(document, anchor, { width: 300, height: 220 }, undefined, excluded)),
    width: 300, height: 220, zIndex: Math.max(-1, ...document.nodes.map(node => node.zIndex)) + 1,
  }
  const operations: CanvasAtomicOperation[] = existing ? [] : [{ type: 'node.create', node: group }]
  if (['storyboards', 'clips'].includes(input.kind) && added.length) {
    const placed = document.nodes.filter(node => node.groupId === id)
    const size = { width: Math.max(...[...placed, ...added].map(node => node.width)), height: Math.max(...[...placed, ...added].map(node => node.height)) }
    const collator = new Intl.Collator('zh-CN', { numeric: true })
    for (const node of [...added].sort((a, b) => collator.compare(a.title ?? '', b.title ?? ''))) {
      const position = textGridPosition(placed, group, size)
      operations.push({ type: 'node.update', nodeId: node.id, patch: { type: node.type, groupId: id, ...position } })
      placed.push({ ...node, ...position, groupId: id })
    }
  } else {
    operations.push(...added.map(node => ({ type: 'node.update' as const, nodeId: node.id, patch: { type: node.type, groupId: id } })))
  }
  return { ...result, group, operation: { type: 'node.batch', operations } }
}
