import { isProductionRecord, type CanvasDocument, type CanvasNode, type TextCanvasNode } from '@monkeyai/protocol'
import { CanvasError } from './store.ts'

type Rect = { x: number; y: number; width: number; height: number }
const GAP = 48

/** 只移动新容器；透明文字覆盖层、图层和原位填充保持原位。 */
export function avoidContainerOverlap(document: CanvasDocument, node: CanvasNode): void {
  if (document.nodes.some(existing => existing.id === node.id) || node.hidden
    || isProductionRecord(node) || node.type === 'html' && node.passThrough
    || node.type === 'image' && node.layerGroupId) return
  const bounds = rect(node)
  const obstacles = document.nodes.filter(existing => existing.groupId === node.groupId && !existing.hidden && !isProductionRecord(existing)
    && !(existing.type === 'html' && existing.passThrough)).map(rect)
  const free = (point: { x: number; y: number }) => obstacles.every(item =>
    point.x + bounds.width + GAP <= item.x || point.x >= item.x + item.width + GAP
    || point.y + bounds.height + GAP <= item.y || point.y >= item.y + item.height + GAP)
  if (obstacles.every(item => bounds.x + bounds.width <= item.x || bounds.x >= item.x + item.width
    || bounds.y + bounds.height <= item.y || bounds.y >= item.y + item.height)) return
  const candidates = obstacles.flatMap(item => [
    { x: item.x + item.width + GAP, y: bounds.y },
    { x: bounds.x, y: item.y + item.height + GAP },
    { x: item.x - bounds.width - GAP, y: bounds.y },
    { x: bounds.x, y: item.y - bounds.height - GAP },
  ]).sort((a, b) => Math.hypot(a.x - bounds.x, a.y - bounds.y) - Math.hypot(b.x - bounds.x, b.y - bounds.y))
  const point = candidates.find(free)!
  node.x += point.x - bounds.x
  node.y += point.y - bounds.y
}

export function placementText(document: CanvasDocument, nodeId: string | undefined): TextCanvasNode | undefined {
  if (nodeId === undefined) return undefined
  const node = document.nodes.find(node => node.id === nodeId)
  if (node?.type !== 'text' || node.hidden) throw new CanvasError('invalid_canvas_placement_source')
  return node
}

/** 收纳组是平级的：文稿在组内时，新收纳卡靠近主画布上的父组，而不是其成员的内部坐标。 */
export function visiblePlacementSource(document: CanvasDocument, node: CanvasNode): CanvasNode {
  return node.groupId ? document.nodes.find(item => item.id === node.groupId && item.type === 'group') ?? node : node
}

function rect(node: CanvasNode): Rect {
  const radians = ('rotation' in node ? node.rotation ?? 0 : 0) * Math.PI / 180
  const width = Math.abs(node.width * Math.cos(radians)) + Math.abs(node.height * Math.sin(radians))
  const height = Math.abs(node.width * Math.sin(radians)) + Math.abs(node.height * Math.cos(radians))
  return { x: node.x + (node.width - width) / 2, y: node.y + (node.height - height) / 2, width, height }
}

/** 文稿固定三列逐行填空；障碍只影响新节点，不重排用户已有布局。 */
export function textGridPosition(nodes: CanvasNode[], origin: { x: number; y: number }, size: { width: number; height: number }): { x: number; y: number } {
  const obstacles = nodes.filter(node => !node.hidden && !isProductionRecord(node)).map(rect)
  const stride = size.height + GAP
  // 空位只会在障碍底边之后出现，不逐行扫描巨大或远处的容器。
  const rows = [...new Set([0, ...obstacles.map(item => Math.max(0, Math.ceil((item.y + item.height + GAP - origin.y) / stride)))])].sort((a, b) => a - b)
  for (const row of rows) {
    for (let column = 0; column < 3; column++) {
      const point = { x: origin.x + column * (size.width + GAP), y: origin.y + row * stride }
      if (obstacles.every(item => point.x + size.width + GAP <= item.x || point.x >= item.x + item.width + GAP || point.y + size.height + GAP <= item.y || point.y >= item.y + item.height + GAP)) return point
    }
  }
  throw new CanvasError('invalid_canvas_text_position')
}

export function textPlacementNear(document: CanvasDocument, source: CanvasNode, size: { width: number; height: number }, groupId: string | undefined): { x: number; y: number } {
  const anchor = rect(source)
  return textGridPosition(document.nodes.filter(node => node.groupId === groupId), { x: anchor.x + anchor.width + GAP, y: anchor.y }, size)
}

/** 先找文稿四周的空位，再按局部障碍边界找最近空位，不能以整张画布的最右边为起点。 */
export function placementNear(document: CanvasDocument, source: CanvasNode, size: { width: number; height: number }, groupId: string | undefined, excluded: ReadonlySet<string> = new Set()): { x: number; y: number } {
  const anchor = rect(source)
  const obstacles = document.nodes.filter(node => !node.hidden && !isProductionRecord(node) && node.groupId === groupId && !excluded.has(node.id)).map(rect)
  const sides = (item: Rect) => [
    { x: item.x + item.width + GAP, y: anchor.y },
    { x: anchor.x, y: item.y + item.height + GAP },
    { x: item.x - size.width - GAP, y: anchor.y },
    { x: anchor.x, y: item.y - size.height - GAP },
  ]
  const free = (point: { x: number; y: number }) => obstacles.every(item => point.x + size.width + GAP <= item.x || point.x >= item.x + item.width + GAP || point.y + size.height + GAP <= item.y || point.y >= item.y + item.height + GAP)
  const immediate = sides(anchor).find(free)
  if (immediate) return immediate
  const distance = (point: { x: number; y: number }) => Math.hypot(point.x + size.width / 2 - (anchor.x + anchor.width / 2), point.y + size.height / 2 - (anchor.y + anchor.height / 2))
  const candidates = obstacles.flatMap(sides).sort((a, b) => distance(a) - distance(b))
  return candidates.find(free)!
}
