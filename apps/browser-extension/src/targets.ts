/**
 * [INPUT]: 依赖 CDP DOMSnapshot 的节点、布局与样式；元素检查函数在目标 frame 的隔离上下文执行。
 * [OUTPUT]: 导出 customClickCandidates、inspectTarget，以及 DOM 快照、候选和检查结果契约与常量。
 * [POS]: page 的 DOM 补充层；补足缺失 ARIA 角色的控件，不接收模型脚本或返回输入值。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

export const TARGET_STYLES = ['cursor', 'visibility', 'display', 'opacity', 'pointer-events']
export const CUSTOM_TARGET_LIMIT = 200

export interface DOMSnapshot {
  strings: string[]
  documents: {
    frameId: number
    nodes: { parentIndex: number[]; nodeType: number[]; nodeName: number[]; backendNodeId: number[]; isClickable?: { index: number[] } }
    layout: { nodeIndex: number[]; styles: number[][]; bounds: number[][] }
  }[]
}

export interface ClickCandidate { backendNodeId: number; parentId?: number }

// -- DOM 候选：先检查子节点，确认名称后再由调用方去除重复祖先。 --
export function customClickCandidates(snapshot: DOMSnapshot, frameId: string, semanticTargets: Set<number>): ClickCandidate[] {
  const document = snapshot.documents.find(document => snapshot.strings[document.frameId] === frameId)
  if (!document) return []
  const { nodes, layout } = document
  const layouts = new Map(layout.nodeIndex.map((node, index) => [node, index]))
  const listeners = new Set(nodes.isClickable?.index)
  const blocked: boolean[] = [], candidates = new Set<number>(), semantic: number[] = []
  for (let index = 0; index < nodes.backendNodeId.length; index++) {
    const parent = nodes.parentIndex[index], tag = snapshot.strings[nodes.nodeName[index]]
    if (semanticTargets.has(nodes.backendNodeId[index])) semantic.push(index)
    const position = layouts.get(index)
    const styles = position === undefined ? [] : layout.styles[position].map(value => snapshot.strings[value])
    blocked[index] = !!blocked[parent] || semanticTargets.has(nodes.backendNodeId[index]) || ['INPUT', 'TEXTAREA', 'SELECT', 'OPTION', 'BUTTON'].includes(tag) || styles[3] === '0'
    if (blocked[index] || nodes.nodeType[index] !== 1 || position === undefined || ['HTML', 'BODY'].includes(tag)) continue
    const [, , width, height] = layout.bounds[position]
    if (width <= 0 || height <= 0 || styles[1] !== 'visible' || styles[2] === 'none' || styles[4] === 'none') continue
    if (listeners.has(index) || styles[0] === 'pointer') candidates.add(index)
  }
  const ancestors = new Set<number>()
  for (const index of semantic) {
    for (let parent = nodes.parentIndex[index]; parent >= 0 && !ancestors.has(parent); parent = nodes.parentIndex[parent]) {
      ancestors.add(parent)
      candidates.delete(parent)
    }
  }
  // CDP 按 DOM 前序展开节点；子树末尾相同时，较深节点先检查。
  const subtreeEnd = nodes.parentIndex.map((_, index) => index)
  for (let index = subtreeEnd.length - 1; index >= 0; index--) {
    const parent = nodes.parentIndex[index]
    if (parent >= 0) subtreeEnd[parent] = Math.max(subtreeEnd[parent], subtreeEnd[index])
  }
  return [...candidates].sort((a, b) => subtreeEnd[a] - subtreeEnd[b] || b - a).map(index => {
    let parent = nodes.parentIndex[index]
    while (parent >= 0 && !candidates.has(parent)) parent = nodes.parentIndex[parent]
    return { backendNodeId: nodes.backendNodeId[index], ...(parent >= 0 ? { parentId: nodes.backendNodeId[parent] } : {}) }
  })
}

export interface TargetDetails {
  name: string
  x: number
  y: number
  editable: boolean
  type: string
  readOnly: boolean
  disabled: boolean
  visible: boolean
  valid: boolean
}

// -- 此函数会序列化后交给 CDP；只能依赖当前文档的标准 DOM API。 --
export function inspectTarget(this: HTMLElement, includeName: boolean): TargetDetails {
  const rect = this.getBoundingClientRect()
  const x = Math.max(0, Math.min(innerWidth - 1, rect.x + rect.width / 2))
  const y = Math.max(0, Math.min(innerHeight - 1, rect.y + rect.height / 2))
  const root = this.getRootNode() as Document | ShadowRoot
  const hit = root.elementFromPoint ? root.elementFromPoint(x, y) : document.elementFromPoint(x, y)
  const control = this as HTMLInputElement
  const type = String(control.type || '').toLowerCase()
  let disabled = !!control.disabled
  let visible = this.isConnected && this.ownerDocument === document && rect.width > 0 && rect.height > 0 && this.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
  for (let ancestor: Element | null = this; ancestor; ancestor = ancestor.assignedSlot ?? ancestor.parentElement ?? (ancestor.getRootNode() as ShadowRoot).host ?? null) {
    if (ancestor.getAttribute('aria-disabled') === 'true') disabled = true
    if (ancestor.hasAttribute('inert') || ancestor.getAttribute('aria-hidden') === 'true') visible = false
  }
  return {
    name: includeName ? (this.getAttribute('aria-label') || this.innerText || this.textContent || this.getAttribute('title') || '').replace(/\s+/g, ' ').trim().slice(0, 2048) : '',
    x, y, type, disabled,
    readOnly: !!control.readOnly || this.getAttribute('aria-readonly') === 'true',
    editable: this.tagName === 'TEXTAREA' || this.isContentEditable || this.tagName === 'INPUT' && ['text', 'search', 'email', 'url', 'tel', 'number'].includes(type),
    visible,
    valid: visible && !disabled && (hit === this || this.contains(hit)),
  }
}
