/**
 * [INPUT]: 依赖页面里已有的分栏、预览、对话、弹窗和工程面板。
 * [OUTPUT]: 点击或聚焦均同步独立区域；文件正文、对话历史和输入互不连带，快捷键与桌面菜单共用正文全选，其他原生编辑保持不变。
 * [POS]: 文字选择边界；不拦截拖选、复制或其他快捷键，也不改会话多选、画布对象选择和终端自己的选区。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

/** 点击或聚焦这些容器才切换全选区域；越靠内的优先。 */
export const SELECT_REGION_SELECTOR = [
  '.conversation-composer',
  '.chat-page',
  '.chat-scroll',
  '.workspace-terminal',
  '.workspace-panel',
  '.file-panel-body',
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
  const region = target.closest(SELECT_REGION_SELECTOR) as Element | null
  return region?.matches('.chat-page') ? region.querySelector('.chat-scroll') ?? region : region
}

export function activeSelectRegion(doc: Document): Element | null {
  return doc.querySelector(`[${SCOPE}="active"]`)
}

/** 点击或聚焦区域时切换；区域外的菜单和空白不改上次的范围。 */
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

/** 返回 false 时交还原生编辑，例如输入框、终端或独立网页。 */
export function selectScopedContent(doc: Document, region: Element | null = activeSelectRegion(doc)): boolean {
  if (editingHost(doc) || !region?.matches('.file-panel-body, .chat-scroll')) return false
  const selection = doc.getSelection()
  if (!selection) return false
  applySelectScope(doc, region)
  const range = doc.createRange()
  range.selectNodeContents(region)
  selection.removeAllRanges()
  selection.addRange(range)
  collapseOutsideFields(doc, region)
  return true
}

export function installSelectScope(doc: Document = document): () => void {
  let frame: number | undefined
  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0 && event.button !== 2) return
    const region = selectionRegion(event.target)
    if (!region) return
    applySelectScope(doc, region)
    // 同一次按下就要能拖选，样式得在浏览器开始选字前生效。
    void doc.documentElement.offsetWidth
  }
  const onFocusIn = (event: FocusEvent) => {
    applySelectScope(doc, selectionRegion(event.target))
  }
  const onSelectionChangeEvent = () => {
    const view = doc.defaultView
    if (!view || frame !== undefined) return
    // 等浏览器完成原生选择后再检查；同一帧的连续变化只处理一次。
    frame = view.requestAnimationFrame(() => {
      frame = undefined
      confineDocumentSelection(doc)
    })
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey || !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'a' || editingHost(doc)) return
    const region = selectionRegion(event.target) ?? activeSelectRegion(doc)
    // 直接选择正文，避免原生整页全选先涂亮输入框占位文字。
    if (selectScopedContent(doc, region)) event.preventDefault()
  }
  const onSelectAll = (event: Event) => {
    if (!event.defaultPrevented && selectScopedContent(doc)) event.preventDefault()
  }
  doc.addEventListener('pointerdown', onPointerDown, true)
  doc.addEventListener('focusin', onFocusIn, true)
  doc.addEventListener('selectionchange', onSelectionChangeEvent)
  doc.addEventListener('keydown', onKeyDown)
  doc.addEventListener('monkeyai:select-all', onSelectAll)
  return () => {
    if (frame !== undefined) doc.defaultView?.cancelAnimationFrame(frame)
    doc.removeEventListener('pointerdown', onPointerDown, true)
    doc.removeEventListener('focusin', onFocusIn, true)
    doc.removeEventListener('selectionchange', onSelectionChangeEvent)
    doc.removeEventListener('keydown', onKeyDown)
    doc.removeEventListener('monkeyai:select-all', onSelectAll)
  }
}
