import { isProductionRecord, MAX_CANVAS_GROUP_MEMBERS, type CanvasAtomicOperation, type CanvasNode, type CanvasOperation, type GroupCanvasNode } from '@monkeyai/protocol'

export function canvasScopeNodes(nodes: CanvasNode[], groupId?: string): CanvasNode[] {
  return nodes.filter(node => !isProductionRecord(node) && (node.groupId ?? undefined) === groupId)
}

export function canvasSelectedContentNodes(nodes: CanvasNode[], nodeIds: string[]) {
  const selected = new Set(nodeIds)
  return nodes.filter((node): node is Exclude<CanvasNode, GroupCanvasNode> => node.type !== 'group' && !isProductionRecord(node) && (selected.has(node.id) || node.groupId !== undefined && selected.has(node.groupId)))
}

export function createCanvasGroup(nodes: CanvasNode[], memberIds: string[], scale: number, id: string): CanvasOperation {
  const ids = new Set(memberIds)
  const members = nodes.filter(node => ids.has(node.id))
  if (members.length < 2 || members.length !== ids.size || members.length > MAX_CANVAS_GROUP_MEMBERS || members.some(node => node.type === 'group' || node.groupId || node.locked)) throw new Error('invalid_canvas_group_selection')
  const storyboard = members.every(node => node.type === 'text' && node.textRole === 'storyboard')
  const prefix = storyboard ? '分镜组' : '容器组'
  const names = new Set(nodes.filter(node => node.type === 'group').map(node => node.title))
  let index = 1
  while (names.has(`${prefix} ${index}`)) index++
  const visualScale = Math.max(0.05, scale)
  const node: GroupCanvasNode = {
    id, type: 'group', title: `${prefix} ${index}`,
    x: Math.min(...members.map(node => node.x)), y: Math.min(...members.map(node => node.y)),
    width: Math.min(4096, 300 / visualScale), height: Math.min(3072, 220 / visualScale),
    zIndex: Math.max(0, ...nodes.map(node => node.zIndex)) + 1,
  }
  return { type: 'node.batch', operations: [
    { type: 'node.create', node },
    ...members.map(member => ({ type: 'node.update' as const, nodeId: member.id, patch: { type: member.type, groupId: id } })),
  ] }
}

export function canvasGroupDropTarget(nodes: CanvasNode[], memberIds: string[], point: { x: number; y: number }, blocked: (node: CanvasNode) => boolean): GroupCanvasNode | undefined {
  const ids = new Set(memberIds)
  const members = nodes.filter(node => ids.has(node.id))
  if (!members.length || members.length !== ids.size || members.some(node => node.type === 'group' || node.groupId || blocked(node))) return
  const target = nodes.filter((node): node is GroupCanvasNode => node.type === 'group' && !node.hidden && point.x >= node.x && point.x <= node.x + node.width && point.y >= node.y && point.y <= node.y + node.height).sort((a, b) => b.zIndex - a.zIndex || nodes.indexOf(b) - nodes.indexOf(a))[0]
  return target && !blocked(target) ? target : undefined
}

export function moveCanvasNodesToGroup(nodes: CanvasNode[], memberIds: string[], groupId: string): CanvasOperation {
  const ids = new Set(memberIds)
  const members = nodes.filter(node => ids.has(node.id))
  const group = nodes.find(node => node.id === groupId && node.type === 'group')
  const existing = nodes.filter(node => node.groupId === groupId)
  // 目标组成员数必须留在上限内，否则删除分组后无法一次撤销。
  if (!group || !members.length || members.length !== ids.size || existing.length + members.length > MAX_CANVAS_GROUP_MEMBERS || members.some(node => node.type === 'group' || node.groupId === groupId || node.locked)) throw new Error('invalid_canvas_group_selection')
  const groupIds = new Set([groupId, ...members.flatMap(node => node.groupId ? [node.groupId] : [])])
  if (nodes.some(node => (groupIds.has(node.id) || node.groupId && groupIds.has(node.groupId)) && node.locked)) throw new Error('canvas_node_locked')
  // Append beside existing content without changing the incoming selection's relative layout.
  const x = existing.length ? Math.max(...existing.map(node => node.x + node.width)) + 40 : group.x
  const y = existing.length ? Math.min(...existing.map(node => node.y)) : group.y
  const dx = x - Math.min(...members.map(node => node.x)), dy = y - Math.min(...members.map(node => node.y))
  return { type: 'node.batch', operations: members.map(node => ({ type: 'node.update', nodeId: node.id, patch: { type: node.type, groupId, x: node.x + dx, y: node.y + dy } })) }
}

export type CanvasRect = { x: number; y: number; width: number; height: number }

/**
 * 拖出分组：命中区是组内视图里的面包屑浮层，矩形已由调用方换算到世界坐标。
 * 组成员只要有一个在忙就整组锁定，和「取消分组」保持一致，避免只移出其中一部分。
 */
export function canvasGroupLeaveTarget(nodes: CanvasNode[], memberIds: string[], groupId: string, point: { x: number; y: number }, zone: CanvasRect | undefined, blocked: (node: CanvasNode) => boolean): GroupCanvasNode | undefined {
  const ids = new Set(memberIds)
  const group = nodes.find((node): node is GroupCanvasNode => node.id === groupId && node.type === 'group')
  const members = nodes.filter(node => ids.has(node.id))
  if (!zone || !group || !members.length || members.length !== ids.size || members.some(node => node.type === 'group' || node.groupId !== groupId || blocked(node)) || blocked(group)) return
  return point.x >= zone.x && point.x <= zone.x + zone.width && point.y >= zone.y && point.y <= zone.y + zone.height ? group : undefined
}

export function removeCanvasNodesFromGroup(nodes: CanvasNode[], memberIds: string[], groupId: string): CanvasOperation {
  const ids = new Set(memberIds)
  const members = nodes.filter(node => ids.has(node.id))
  const group = nodes.find(node => node.id === groupId && node.type === 'group')
  if (!group || !members.length || members.length !== ids.size || members.some(node => node.type === 'group' || node.groupId !== groupId || node.locked)) throw new Error('invalid_canvas_group_selection')
  if (group.locked || nodes.some(node => node.groupId === groupId && node.locked)) throw new Error('canvas_node_locked')
  // 落到分组卡片右侧并保留本次移出内容的相对排布：留在原坐标会被不透明的卡片盖住。
  // 落点左上角压在别的容器上时整块顺延到它右侧，连续移出不会叠在同一位置。
  // 成员可以全部移出，空分组卡片保留，和逐个删除成员的表现一致。
  const outside = nodes.filter(node => node.id !== group.id && !node.groupId)
  let x = group.x + group.width + 40
  for (let step = 0; step < outside.length; step++) {
    const hit = outside.find(node => x >= node.x && x < node.x + node.width && group.y >= node.y && group.y < node.y + node.height)
    if (!hit) break
    x = hit.x + hit.width + 40
  }
  const dx = x - Math.min(...members.map(node => node.x)), dy = group.y - Math.min(...members.map(node => node.y))
  return { type: 'node.batch', operations: members.map(node => ({ type: 'node.update', nodeId: node.id, patch: { type: node.type, groupId: null, x: node.x + dx, y: node.y + dy } })) }
}

export function arrangeCanvasGroup(nodes: CanvasNode[], groupId: string): CanvasOperation | undefined {
  const group = nodes.find(node => node.id === groupId && node.type === 'group')
  if (!group) throw new Error('invalid_canvas_group_selection')
  const members = nodes.filter(node => node.groupId === groupId)
  if (group.locked || members.some(node => node.locked)) throw new Error('canvas_node_locked')
  if (members.length < 2) return
  const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })
  members.sort((a, b) => collator.compare(a.title?.trim() || '', b.title?.trim() || ''))
  const columns = Math.ceil(Math.sqrt(members.length)), gap = 40
  const widths = Array.from({ length: columns }, (_, column) => Math.max(...members.filter((_, index) => index % columns === column).map(node => node.width)))
  const originX = Math.min(...members.map(node => node.x)), originY = Math.min(...members.map(node => node.y))
  const operations: CanvasAtomicOperation[] = []
  let y = originY
  for (let start = 0; start < members.length; start += columns) {
    const row = members.slice(start, start + columns)
    let x = originX
    for (const [column, node] of row.entries()) {
      if (node.x !== x || node.y !== y) operations.push({ type: 'node.move', nodeId: node.id, x, y })
      x += widths[column]! + gap
    }
    y += Math.max(...row.map(node => node.height)) + gap
  }
  return operations.length ? { type: 'node.batch', operations } : undefined
}

export function ungroupCanvasNodes(nodes: CanvasNode[], groupId: string): CanvasOperation {
  return { type: 'node.batch', operations: [
    ...nodes.filter(node => node.groupId === groupId).map(node => ({ type: 'node.update' as const, nodeId: node.id, patch: { type: node.type, groupId: null } })),
    { type: 'node.delete', nodeId: groupId },
  ] }
}
