/**
 * [INPUT]: 依赖页面里已有的分栏、预览、对话、弹窗和工程面板。
 * [OUTPUT]: 记住最后一次点进的区域，让全选只覆盖该区域里可选择的正文。
 * [POS]: 文字选择边界；不拦截拖选、复制或其他快捷键，也不改会话多选、画布对象选择和终端自己的选区。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

/** 点进这些容器才算换了全选区域；越靠内的优先。 */
export const SELECT_REGION_SELECTOR = [
  '.conversation-composer',
  '.chat-page',
  '.workspace-terminal',
  '.workspace-panel',
  '.session-workspace-tools',
  '.app-sidebar',
  '.media-project-preview',
  '.media-project-library',
  '.media-project-timeline',
  '[role="dialog"]',
  '[role="alertdialog"]',
].join(', ')

const SCOPE = 'data-select-scope'

export function selectionRegion(target: EventTarget | null): Element | null {
  if (!target || !('closest' in target) || typeof target.closest !== 'function') return null
  return target.closest(SELECT_REGION_SELECTOR)
}

export function activeSelectRegion(doc: Document): Element | null {
  return doc.querySelector(`[${SCOPE}="active"]`)
}

/** 只在点进一个区域时切换；点按钮、菜单或区域外的空白不改上次的区域。 */
export function applySelectScope(doc: Document, region: Element | null): void {
  if (!region) return
  const current = activeSelectRegion(doc)
  if (current === region) return
  current?.removeAttribute(SCOPE)
  region.setAttribute(SCOPE, 'active')
  doc.documentElement.setAttribute(SCOPE, '')
}

function editingHost(doc: Document): Element | null {
  const active = doc.activeElement
  if (!active) return null
  const tag = active.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || ('isContentEditable' in active && active.isContentEditable)) return active
  return null
}

function inside(node: Node | null, region: Element): boolean {
  if (!node) return false
  const element = node.nodeType === 1 ? node : node.parentElement
  return Boolean(element && region.contains(element))
}

function isTextField(element: Element): element is HTMLInputElement | HTMLTextAreaElement {
  return element.tagName === 'TEXTAREA' || element.tagName === 'INPUT'
}

/** 全选会给页面上每个输入框单独画选区，user-select 挡不住。区域外的收成光标。 */
export function collapseOutsideFields(doc: Document, region: Element): void {
  const active = doc.activeElement
  for (const field of doc.querySelectorAll('textarea, input')) {
    if (!isTextField(field) || region.contains(field) || field === active) continue
    const start = field.selectionStart
    const end = field.selectionEnd
    if (start == null || end == null || start === end) continue
    try { field.setSelectionRange(start, start) } catch { /* 数字框等不支持选区 */ }
  }
}

/** 原生全选若从区域外起笔，收回到该区域；正在编辑的输入框不动，区域内起笔的拖选也不改成整段全选。 */
export function confineDocumentSelection(doc: Document): void {
  const region = activeSelectRegion(doc)
  if (!region) return
  collapseOutsideFields(doc, region)
  const selection = doc.getSelection()
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return
  const host = editingHost(doc)
  if (host && inside(selection.anchorNode, host)) return
  for (let index = 0; index < selection.rangeCount; index++) {
    const range = selection.getRangeAt(index)
    if (inside(range.startContainer, region)) return
  }
  const range = doc.createRange()
  range.selectNodeContents(region)
  selection.removeAllRanges()
  selection.addRange(range)
}

export function installSelectScope(doc: Document = document): () => void {
  let confining = false
  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0 && event.button !== 2) return
    const region = selectionRegion(event.target)
    if (!region) return
    applySelectScope(doc, region)
    // 同一次按下就要能拖选，样式得在浏览器开始选字前生效。
    void doc.documentElement.offsetWidth
  }
  const onSelectionChange = () => {
    if (confining) return
    confining = true
    try { confineDocumentSelection(doc) } finally { confining = false }
  }
  const onSelectionChangeEvent = () => {
    const view = doc.defaultView
    if (!view) return
    // 不能在 selectionchange 里同步改选区，浏览器会在监听返回后覆盖这次修改。
    view.queueMicrotask(() => onSelectionChange())
    view.requestAnimationFrame(() => onSelectionChange())
  }
  doc.addEventListener('pointerdown', onPointerDown, true)
  doc.addEventListener('selectionchange', onSelectionChangeEvent)
  return () => {
    doc.removeEventListener('pointerdown', onPointerDown, true)
    doc.removeEventListener('selectionchange', onSelectionChangeEvent)
  }
}
