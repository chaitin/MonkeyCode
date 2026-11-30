/**
 * [INPUT]: 画布节点、层级与世界坐标，以及创建或排布时的界面语言。
 * [OUTPUT]: 计算分组选择、拖入移出、拆组和按名称排列的原子画布操作。
 * [POS]: 分组交互的纯几何与操作规则；现有节点名称保留，视图决定新组的名称。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { isProductionRecord, MAX_CANVAS_GROUP_MEMBERS, type CanvasAtomicOperation, type CanvasNode, type CanvasOperation, type GroupCanvasNode } from '@monkeyai/protocol'

export function canvasScopeNodes(nodes: CanvasNode[], groupId?: string): CanvasNode[] {
  return nodes.filter(node => !isProductionRecord(node) && (node.groupId ?? undefined) === groupId)
}

export function canvasSelectedContentNodes(nodes: CanvasNode[], nodeIds: string[]) {
  const selected = new Set(nodeIds)
  return nodes.filter((node): node is Exclude<CanvasNode, GroupCanvasNode> => node.type !== 'group' && !isProductionRecord(node) && (selected.has(node.id) || node.groupId !== undefined && selected.has(node.groupId)))
}

/** 输入框叉掉一个内容容器：只改选区，不删节点。分组被选中时不能只删成员 id，否则该成员仍会随分组进入下一条消息。 */
export function canvasSelectionWithoutContentNode(nodes: CanvasNode[], selection: { nodeIds: string[]; focusedNodeId?: string } | undefined, dismissedId: string): { nodeIds: string[]; focusedNodeId?: string } {
  const nodeIds = selection?.nodeIds ?? []
  const selected = new Set(nodeIds)
  const next = new Set(nodeIds.filter(id => id !== dismissedId))
  for (const node of nodes) {
    if (node.id !== dismissedId || node.type === 'group' || isProductionRecord(node) || !node.groupId || !selected.has(node.groupId)) continue
    next.delete(node.groupId)
    for (const member of nodes) {
      if (member.type !== 'group' && !isProductionRecord(member) && member.groupId === node.groupId && member.id !== dismissedId) next.add(member.id)
    }
  }
  const ids = [...next]
  const focusedNodeId = selection?.focusedNodeId && ids.includes(selection.focusedNodeId) ? selection.focusedNodeId : ids.at(-1)
  return { nodeIds: ids, ...(focusedNodeId ? { focusedNodeId } : {}) }
}

export function createCanvasGroup(nodes: CanvasNode[], memberIds: string[], scale: number, id: string,
  labels = { group: '容器组', storyboard: '分镜组', locale: 'zh-CN' },
): CanvasOperation {
  const ids = new Set(memberIds)
  const members = nodes.filter(node => ids.has(node.id))
  if (members.length < 2 || members.length !== ids.size || members.length > MAX_CANVAS_GROUP_MEMBERS || members.some(node => node.type === 'group' || node.groupId || node.locked)) throw new Error('invalid_canvas_group_selection')
  const storyboard = members.every(node => node.type === 'text' && node.textRole === 'storyboard')
  const names = new Set(nodes.filter(node => node.type === 'group').map(node => node.title))
  let index = 1
  const prefix = storyboard ? labels.storyboard : labels.group
  const numbers = new Intl.NumberFormat(labels.locale, { useGrouping: false })
  let title = prefix + ' ' + numbers.format(index)
  while (names.has(title)) title = prefix + ' ' + numbers.format(++index)
  const visualScale = Math.max(0.05, scale)
  const node: GroupCanvasNode = {
    id, type: 'group', title,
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

export function arrangeCanvasGroup(nodes: CanvasNode[], groupId: string, locale = 'zh-CN'): CanvasOperation | undefined {
  const group = nodes.find(node => node.id === groupId && node.type === 'group')
  if (!group) throw new Error('invalid_canvas_group_selection')
  const members = nodes.filter(node => node.groupId === groupId)
  if (group.locked || members.some(node => node.locked)) throw new Error('canvas_node_locked')
  if (members.length < 2) return
  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' })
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

export type GroupBreadcrumbObstacle = { kind: 'switch' | 'navigation'; top: number; bottom: number; left: number; right: number; width: number; height: number }

/** 只认和面包屑同一横带相交的障碍。左侧取表面入口右缘，右侧取画布导航左缘。 */
export function groupBreadcrumbChromeEdges(frameWidth: number, crumbTop: number, crumbBottom: number, obstacles: GroupBreadcrumbObstacle[]) {
  let switchRight = 0
  let rightLimit = frameWidth
  for (const obstacle of obstacles) {
    if (obstacle.width <= 0 || obstacle.height <= 0 || obstacle.bottom <= crumbTop + 0.5 || obstacle.top >= crumbBottom - 0.5) continue
    if (obstacle.kind === 'switch') switchRight = Math.max(switchRight, obstacle.right)
    if (obstacle.kind === 'navigation') rightLimit = Math.min(rightLimit, obstacle.left)
  }
  return { switchRight, rightLimit }
}

/**
 * 面包屑默认居中。只有居中后的左缘会伸进表面入口时才右移，并在右缘障碍前收缩。
 * 返回 null 表示保持居中，避免入口收起后仍停在让位位置。
 */
export function groupBreadcrumbAvoidance(input: { frameWidth: number; naturalWidth: number; switchRight: number; rightLimit: number; gap?: number }): { minLeft: number; maxWidth: number } | null {
  const gap = input.gap ?? 8
  if (!(input.frameWidth > 0) || !(input.naturalWidth > 0)) return null
  const minLeft = Math.ceil(Math.max(0, input.switchRight) + gap)
  const rightLimit = input.rightLimit > 0 && input.rightLimit < input.frameWidth ? input.rightLimit : input.frameWidth
  const centeredLeft = (input.frameWidth - input.naturalWidth) / 2
  if (centeredLeft >= minLeft - 0.5) return null
  return { minLeft, maxWidth: Math.max(0, Math.floor(rightLimit - gap - minLeft)) }
}
