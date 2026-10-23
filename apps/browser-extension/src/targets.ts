/**
 * [INPUT]: 依赖 CDP DOMSnapshot 的节点、布局与样式；元素检查函数在目标 frame 的隔离上下文执行。
 * [OUTPUT]: 导出 protectedTargets、customClickCandidates、inspectTarget、setControlValue，以及 DOM 快照与检查结果契约。
 * [POS]: page 的 DOM 补充层；补足缺失 ARIA 角色的控件，复核可交互状态，并为结构化表单值派发原生事件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

export const TARGET_STYLES = ['cursor', 'visibility', 'display', 'opacity', 'pointer-events']
export const CUSTOM_TARGET_LIMIT = 200

export interface DOMSnapshot {
  strings: string[]
  documents: {
    frameId: number
    nodes: { parentIndex: number[]; nodeType: number[]; nodeName: number[]; backendNodeId: number[]; attributes?: number[][]; isClickable?: { index: number[] } }
    layout: { nodeIndex: number[]; styles: number[][]; bounds: number[][] }
  }[]
}

export interface ClickCandidate { backendNodeId: number; parentId?: number }

// -- Chromium 不保证 AX 返回 protected 属性，密码类型以 DOM 为补充依据。 --
export function protectedTargets(snapshot: DOMSnapshot, frameId: string): Set<number> {
  const nodes = snapshot.documents.find(document => snapshot.strings[document.frameId] === frameId)?.nodes
  const result = new Set<number>()
  if (!nodes) return result
  for (let i = 0; i < nodes.backendNodeId.length; i++) {
    if (snapshot.strings[nodes.nodeName[i]] !== 'INPUT') continue
    const attributes = nodes.attributes?.[i] ?? []
    for (let a = 0; a < attributes.length; a += 2) {
      if (snapshot.strings[attributes[a]] === 'type' && snapshot.strings[attributes[a + 1]]?.toLowerCase() === 'password') result.add(nodes.backendNodeId[i])
    }
  }
  return result
}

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
    editable: this.tagName === 'TEXTAREA' || this.isContentEditable || this.tagName === 'INPUT' && !['button', 'checkbox', 'radio', 'file', 'hidden', 'submit', 'reset', 'image'].includes(type),
    visible,
    valid: visible && !disabled && (hit === this || this.contains(hit)),
  }
}

// -- 结构化控件通过原生 setter 写值，让 React 等页面框架收到变更事件。 --
export function setControlValue(this: HTMLInputElement | HTMLSelectElement, expected: string | string[]) {
  if (!this.isConnected || this.ownerDocument !== document || this.disabled) throw new Error('target_not_interactable')
  if (this instanceof HTMLSelectElement) {
    if (!Array.isArray(expected) || !this.multiple && expected.length > 1 || expected.some(value => !Array.from(this.options).some(option => option.value === value && !option.disabled))) throw new Error('invalid_input_value')
    for (const option of this.options) option.selected = expected.includes(option.value)
  } else {
    if (typeof expected !== 'string' || this.readOnly) throw new Error('invalid_input_value')
    const probe = this.cloneNode(false) as HTMLInputElement
    probe.value = expected
    if (probe.value !== expected) throw new Error('invalid_input_value')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(this, expected)
  }
  this.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
  this.dispatchEvent(new Event('change', { bubbles: true }))
  const actual = this instanceof HTMLSelectElement ? Array.from(this.selectedOptions, option => option.value) : this.value
  return Array.isArray(expected) ? Array.isArray(actual) && expected.length === actual.length && expected.every(value => actual.includes(value)) : actual === expected
}
