/**
 * [INPUT]: 依赖图表尺寸、视口尺寸与源 SVG。
 * [OUTPUT]: 导出适应视口、定点缩放和隔离 SVG 标识的快照函数及类型。
 * [POS]: Mermaid 与共享缩放查看器使用的纯计算及快照工具。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export interface Size { width: number; height: number }
export interface DiagramTransform { x: number; y: number; scale: number }

export function fitDiagram(diagram: Size, viewport: Size): DiagramTransform {
  const scale = Math.min(1, Math.max(1, viewport.width - 48) / diagram.width, Math.max(1, viewport.height - 48) / diagram.height)
  return { scale, x: (viewport.width - diagram.width * scale) / 2, y: (viewport.height - diagram.height * scale) / 2 }
}

/** Keep the point under the cursor stationary while zooming. */
export function zoomDiagram(view: DiagramTransform, scale: number, point: { x: number; y: number }): DiagramTransform {
  const ratio = scale / view.scale
  return { scale, x: point.x - (point.x - view.x) * ratio, y: point.y - (point.y - view.y) * ratio }
}

export interface DiagramSnapshot extends Size { svg: string }

// Copy the complete SVG, not the preview's clipped/transformed DOM. Rename IDs so
// markers and embedded style rules cannot resolve to the original preview SVG.
export function snapshotDiagram(source: SVGElement, prefix: string): DiagramSnapshot {
  const svg = source.cloneNode(true) as SVGSVGElement
  const box = (svg.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number)
  const positive = (n: number, fallback: number) => Number.isFinite(n) && n > 0 ? n : fallback
  const width = positive(box[2], positive(Number.parseFloat(svg.getAttribute('width') ?? ''), 800))
  const height = positive(box[3], positive(Number.parseFloat(svg.getAttribute('height') ?? ''), 600))
  svg.setAttribute('width', String(width))
  svg.setAttribute('height', String(height))
  svg.style.maxWidth = 'none'
  svg.style.width = `${width}px`
  svg.style.height = `${height}px`
  const nodes = [svg, ...svg.querySelectorAll('*')]
  const ids = new Map(nodes.filter(node => node.id).map(node => [node.id, `${prefix}-${node.id}`]))
  const rewrite = (value: string) => value.replace(/#([\w-]+)/g, (match, id: string) => ids.has(id) ? `#${ids.get(id)}` : match)
  for (const node of nodes) {
    if (node.id) node.id = ids.get(node.id)!
    for (const attr of [...node.attributes]) {
      if (attr.name === 'id') continue
      if (attr.name === 'aria-labelledby' || attr.name === 'aria-describedby')
        node.setAttribute(attr.name, attr.value.split(/\s+/).map(id => ids.get(id) ?? id).join(' '))
      else if (attr.value.includes('#')) node.setAttribute(attr.name, rewrite(attr.value))
    }
    if (node.tagName.toLowerCase() === 'style') node.textContent = rewrite(node.textContent ?? '')
  }
  return { width, height, svg: new XMLSerializer().serializeToString(svg) }
}
