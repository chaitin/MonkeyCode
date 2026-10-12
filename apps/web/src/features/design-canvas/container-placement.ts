export type BlankContainerKind = 'image' | 'video' | 'video-project' | 'audio-project' | 'text' | 'html' | 'slide'

interface Point { x: number; y: number }
interface ViewportSize { width: number; height: number }
interface NodeLabelAnchor extends Point { id: string; zIndex: number; width?: number }

function estimatedTextWidth(value: string): number {
  return [...value].reduce((width, character) => width + (/[^\u0000-\u00ff]/.test(character) ? 12 : character === ' ' ? 4 : 7), 0)
}

export function estimatedNodeLabelWidth(title: string, typeLabel: string | undefined, maxWidth: number): number {
  const typeWidth = typeLabel ? 14 + 4 + 12 + estimatedTextWidth(typeLabel) + 5 : 0
  return Math.min(Math.max(maxWidth, 0), Math.ceil(typeWidth + estimatedTextWidth(title)))
}

function nodeLabelsOverlapHorizontally(a: NodeLabelAnchor, b: NodeLabelAnchor, gap: number): boolean {
  const aRight = a.x + (a.width ?? 0)
  const bRight = b.x + (b.width ?? 0)
  return a.x <= bRight + gap && b.x <= aRight + gap
}

export function nodeLabelStackLevels(nodes: NodeLabelAnchor[], rowPitch = 0): Map<string, number> {
  const levels = new Map<string, number>()
  const pitch = Math.max(rowPitch, 1)
  const remaining = new Set(nodes)

  while (remaining.size > 0) {
    const seed = remaining.values().next().value!
    const group: NodeLabelAnchor[] = []
    const pending = [seed]
    remaining.delete(seed)
    while (pending.length > 0) {
      const node = pending.pop()!
      group.push(node)
      for (const candidate of remaining) {
        if (nodeLabelsOverlapHorizontally(node, candidate, rowPitch) && Math.abs(node.y - candidate.y) < pitch) {
          remaining.delete(candidate)
          pending.push(candidate)
        }
      }
    }

    const top = Math.min(...group.map(node => node.y))
    const rows: NodeLabelAnchor[][] = []
    const ordered = group.sort((a, b) => a.zIndex - b.zIndex || a.id.localeCompare(b.id))
    for (const node of ordered) {
      const available = rows.findIndex(row => row.every(item => !nodeLabelsOverlapHorizontally(node, item, rowPitch)))
      const row = available < 0 ? rows.length : available
      if (available < 0) rows.push([node])
      else rows[row]!.push(node)
      const level = (node.y - (top - row * pitch)) / pitch
      levels.set(node.id, Number.isFinite(level) ? level : 0)
    }
  }

  return levels
}

const DEFAULT_SIZE: Record<BlankContainerKind, ViewportSize> = {
  image: { width: 480, height: 480 },
  video: { width: 640, height: 360 },
  'video-project': { width: 640, height: 360 },
  'audio-project': { width: 560, height: 180 },
  text: { width: 360, height: 120 },
  html: { width: 1440, height: 900 },
  slide: { width: 1920, height: 1080 },
}

export function blankContainerPlacement(input: {
  kind: BlankContainerKind
  origin: Point
  viewport: ViewportSize
  offset: Point
  scale: number
}): Point & ViewportSize {
  const scale = Math.max(input.scale, 0.01)
  const base = DEFAULT_SIZE[input.kind]
  const media = input.kind === 'image' || input.kind === 'video' || input.kind === 'video-project' || input.kind === 'audio-project' || input.kind === 'text'
  const targetWidth = Math.max(1, input.viewport.width * (media ? 0.55 : 0.72))
  const targetHeight = Math.max(1, input.viewport.height * (media ? 0.45 : 0.72))
  const shrink = Math.min(1, targetWidth / (base.width * scale), targetHeight / (base.height * scale))
  const width = Math.max(1, Math.floor(base.width * shrink))
  const height = Math.max(1, Math.floor(base.height * shrink))
  const edge = 24 / scale
  const left = -input.offset.x / scale + edge
  const top = -input.offset.y / scale + edge
  const right = (input.viewport.width - input.offset.x) / scale - edge
  const bottom = (input.viewport.height - input.offset.y) / scale - edge
  const x = Math.min(Math.max(input.origin.x, left), Math.max(left, right - width))
  const y = Math.min(Math.max(input.origin.y, top), Math.max(top, bottom - height))
  return { x, y, width, height }
}
