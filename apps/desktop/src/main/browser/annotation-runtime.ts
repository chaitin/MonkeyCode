/**
 * [INPUT]: 依赖原生网页、共享调试租约、真实指针及受限属性编辑值。
 * [OUTPUT]: 箭头点选/拖选、有界目标证据快照、同步编号、空文本预览的编辑定位保留、真实悬入选取区的键盘焦点请求、空格完整点击放行、组合输入保护、目标失效通知和与界面语言无关的操作错误码。
 * [POS]: 第三方页的隔离装饰层；不接收批注正文、底图或消息发送能力。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { randomUUID } from 'node:crypto'
import type { Input, WebContents } from 'electron'
import { BROWSER_ANNOTATION_LIMITS, ErrorCode, isBrowserAnnotationTarget, type BrowserAnnotationRect, type BrowserAnnotationTarget } from '@monkeyai/protocol'
import { browserDebugger } from './debugger-session'
import { ANNOTATION_PROPERTY_FIELDS, annotationPropertyRuntime, type AnnotationProperties } from './annotation-properties'

export interface AnnotationSelection { anchor: string; rect: BrowserAnnotationRect; point: { x: number; y: number }; target?: BrowserAnnotationTarget }
export interface AnnotationGeometry { key: string; anchor: string; number: number; rect: BrowserAnnotationRect; point?: { x: number; y: number } }
const runtimes = new WeakMap<WebContents, Promise<AnnotationRuntime>>()

export function annotationSpaceState(event: { type: string; key: string; code?: string; isComposing?: boolean; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean }, held: boolean): boolean | undefined {
  if (event.code !== 'Space' && event.key !== ' ' && event.key !== 'Space') return
  const down = event.type === 'keydown' || event.type === 'keyDown'
  if (!down && event.type !== 'keyup' && event.type !== 'keyUp') return
  if (!held && (!down || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)) return
  return down
}

export class AnnotationRuntime {
  private contextId = 0
  private binding = 'annotation_' + randomUUID().replaceAll('-', '')
  private release: () => void
  private releaseInspect?: () => void
  private pending?: (selection: AnnotationSelection | null) => void
  private disposed = false
  private active = false
  private region = false
  private paused = false
  private hidden = false
  onMarker?: (key: string) => void
  onFocus?: () => void
  onPause?: (paused: boolean) => void
  get isPaused() { return this.paused }
  onMissing?: (anchor: string) => void
  onPosition?: (point: { x: number; y: number } | null) => void
  onDispose?: () => void
  private constructor(private contents: WebContents) { this.release = browserDebugger(contents) }
  static async create(contents: WebContents): Promise<AnnotationRuntime> {
    const runtime = new AnnotationRuntime(contents)
    try { await runtime.install(); return runtime } catch (error) { runtime.dispose(); throw error }
  }
  private send(method: string, params: Record<string, unknown> = {}) { return this.contents.debugger.sendCommand(method, params) }
  private async evaluate(expression: string, failure: string = ErrorCode.annotationPageOperationFailed) {
    if (this.disposed || this.contents.isDestroyed()) return
    const result = await this.send('Runtime.evaluate', { contextId: this.contextId, expression, returnByValue: true })
    if (result.exceptionDetails) throw new Error(failure)
    return result
  }
  private message = (_event: unknown, method: string, params: { name?: string; payload?: string; executionContextId?: number }) => {
    if (this.disposed || method !== 'Runtime.bindingCalled' || params.name !== this.binding || params.executionContextId !== this.contextId || typeof params.payload !== 'string' || params.payload.length > 16384) return
    let event: { type?: string; selection?: AnnotationSelection; key?: string; anchor?: string; point?: { x: number; y: number } | null }
    try { event = JSON.parse(params.payload) } catch { return }
    if (event.type === 'pick' && this.pending && event.selection) {
      const selection = event.selection, r = selection.rect, p = selection.point
      if (typeof selection.anchor !== 'string' || selection.anchor.length > 80 || !r || !p || ![r.x,r.y,r.width,r.height,p.x,p.y].every(Number.isFinite) || r.x < 0 || r.y < 0 || r.width <= 0 || r.height <= 0 || r.x+r.width > 1.000001 || r.y+r.height > 1.000001 || p.x < 0 || p.y < 0 || p.x > 1 || p.y > 1) return
      if (selection.target !== undefined && !isBrowserAnnotationTarget(selection.target)) return
      const resolve = this.pending; this.pending = undefined
      void this.evaluate('globalThis.__annotation.mode(false,' + JSON.stringify(this.region) + ',' + JSON.stringify(this.active && !this.paused) + ')').then(() => resolve(selection), () => resolve(null))
    } else if (event.type === 'focus' && this.active && this.pending && !this.paused) this.onFocus?.()
    else if (event.type === 'marker' && !this.paused && typeof event.key === 'string') this.onMarker?.(event.key)
    else if (event.type === 'missing' && typeof event.anchor === 'string' && event.anchor.length <= 80) this.onMissing?.(event.anchor)
    else if (event.type === 'position' && (event.point === null || event.point && [event.point.x,event.point.y].every(Number.isFinite))) this.onPosition?.(event.point ?? null)
  }
  private navigation = (event: { isMainFrame?: boolean; isSameDocument?: boolean; isInPlace?: boolean }, _url?: string, inPlace?: boolean, mainFrame?: boolean) => {
    if ((event.isMainFrame ?? mainFrame) && !(event.isSameDocument ?? event.isInPlace ?? inPlace)) this.dispose()
  }
  private key = (event: { preventDefault(): void }, input: Input) => {
    if (!this.active) return
    if (input.key === 'Escape' && input.type === 'keyDown') { event.preventDefault(); this.cancelPick() }
    const paused = annotationSpaceState({ ...input, altKey: input.alt, ctrlKey: input.control, metaKey: input.meta, shiftKey: input.shift }, this.paused)
    // 在页面捕获阶段消费空格，避免拦截原生 keyDown 后丢失 keyUp。
    if (paused !== undefined) this.suspend(paused)
  }
  private suspend(paused: boolean) {
    this.paused = paused
    this.onPause?.(paused)
    void this.evaluate('globalThis.__annotation.suspend(' + JSON.stringify(paused) + ');globalThis.__annotation.mode(' + JSON.stringify(this.active && !paused && Boolean(this.pending)) + ',' + JSON.stringify(this.region) + ',' + JSON.stringify(this.active && !paused) + ')').catch(() => {})
  }
  private blur = () => { if (this.paused) this.suspend(false) }
  private async install() {
    const { frameTree } = await this.send('Page.getFrameTree') as { frameTree: { frame: { id: string } } }
    const world = await this.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: this.binding }) as { executionContextId: number }
    this.contextId = world.executionContextId
    await this.send('Runtime.enable')
    await this.send('Runtime.addBinding', { name: this.binding, executionContextId: this.contextId })
    this.contents.debugger.on('message', this.message)
    this.contents.debugger.on('detach', this.dispose)
    this.contents.on('did-start-navigation', this.navigation)
    this.contents.on('destroyed', this.dispose)
    this.contents.on('before-input-event', this.key)
    this.contents.on('blur', this.blur)
    await this.evaluate('(' + pageRuntime.toString() + ')(' + JSON.stringify(this.binding) + ',' + annotationPropertyRuntime.toString() + ',' + JSON.stringify(ANNOTATION_PROPERTY_FIELDS) + ',' + annotationSpaceState.toString() + ',' + annotationTarget.toString() + ',' + JSON.stringify(BROWSER_ANNOTATION_LIMITS.target) + ')')
  }
  setActive(active: boolean) {
    if (active === this.active) return
    if (active) this.releaseInspect = browserDebugger(this.contents, true)
    this.active = active
    if (!active) { this.suspend(false); this.cancelPick(); this.releaseInspect?.(); this.releaseInspect = undefined }
    void this.evaluate('globalThis.__annotation.active(' + JSON.stringify(active) + ');globalThis.__annotation.mode(false,' + JSON.stringify(this.region) + ',' + JSON.stringify(active) + ')').catch(() => {})
  }
  pick(region: boolean, number: number): Promise<AnnotationSelection | null> {
    this.cancelPick()
    if (this.disposed || !this.active) return Promise.resolve(null)
    this.region = region
    return new Promise(resolve => {
      this.pending = resolve
      void this.evaluate('globalThis.__annotation.track(null,null);globalThis.__annotation.mode(' + JSON.stringify(!this.paused) + ',' + JSON.stringify(region) + ',false,' + JSON.stringify(number) + ')').catch(() => this.cancelPick())
    })
  }
  cancelPick() {
    const resolve = this.pending; this.pending = undefined
    void this.evaluate('globalThis.__annotation.mode(false,' + JSON.stringify(this.region) + ',' + JSON.stringify(this.active && !this.paused) + ')').catch(() => {})
    resolve?.(null)
  }
  async marks(items: AnnotationGeometry[]) {
    await this.evaluate('globalThis.__annotation.marks(' + JSON.stringify(items) + ')')
  }
  async viewport(): Promise<AnnotationSelection> {
    const result = await this.evaluate('globalThis.__annotation.viewport()') as { result?: { value?: AnnotationSelection } } | undefined
    if (!result?.result?.value) throw new Error('annotation_viewport_missing')
    return result.result.value
  }
  async properties(anchor: string, updates?: Record<string, string>): Promise<AnnotationProperties | null> {
    const field = updates && Object.keys(updates)[0]
    const failure = field && ANNOTATION_PROPERTY_FIELDS.some(entry => entry.key === field) ? 'annotation_invalid_property:' + field : undefined
    const result = await this.evaluate('globalThis.__annotation.properties.' + (updates ? 'update' : 'read') + '(' + JSON.stringify(anchor) + (updates ? ',' + JSON.stringify(updates) : '') + ')', failure) as { result?: { value?: AnnotationProperties | null } } | undefined
    return result?.result?.value ?? null
  }
  async propertyAction(action: 'checkpoint' | 'rollback' | 'remove' | 'suspend' | 'resume', anchor: string) { await this.evaluate('globalThis.__annotation.properties.' + action + '(' + JSON.stringify(anchor) + ')') }
  async propertyPreview(visible: boolean) { await this.evaluate('globalThis.__annotation.properties.preview(' + JSON.stringify(visible) + ')') }
  async track(anchor: string | null, number?: number) { await this.evaluate('globalThis.__annotation.track(' + JSON.stringify(anchor) + ',' + JSON.stringify(number ?? null) + ')') }
  async hide(hidden: boolean) { this.hidden = hidden; await this.visuals(hidden) }
  async visuals(hidden: boolean) { await this.evaluate('globalThis.__annotation.hide(' + JSON.stringify(hidden) + ')') }
  async withoutVisuals<T>(capture: () => Promise<T>): Promise<T> {
    await this.visuals(true)
    try { return await capture() } finally { await this.visuals(this.hidden).catch(() => {}) }
  }
  dispose = () => {
    if (this.disposed) return
    void this.evaluate('globalThis.__annotation.dispose()').catch(() => {})
    this.disposed = true
    runtimes.delete(this.contents)
    this.pending?.(null); this.pending = undefined
    this.contents.debugger.removeListener('message', this.message)
    this.contents.debugger.removeListener('detach', this.dispose)
    this.contents.removeListener('did-start-navigation', this.navigation)
    this.contents.removeListener('destroyed', this.dispose)
    this.contents.removeListener('before-input-event', this.key)
    this.contents.removeListener('blur', this.blur)
    this.releaseInspect?.(); this.releaseInspect = undefined
    this.release()
    this.onDispose?.()
  }
}
export function annotationRuntime(contents: WebContents): Promise<AnnotationRuntime> {
  let value = runtimes.get(contents)
  if (!value) { value = AnnotationRuntime.create(contents); runtimes.set(contents, value); void value.catch(() => { if (runtimes.get(contents) === value) runtimes.delete(contents) }) }
  return value
}
export async function annotationWithoutVisuals<T>(contents: WebContents, capture: (runtime?: AnnotationRuntime) => Promise<T>): Promise<T> {
  const runtime = await runtimes.get(contents)
  return runtime ? runtime.withoutVisuals(() => capture(runtime)) : capture()
}

/** 只读有限节点；不读取 value、HTML、脚本、隐藏文字或可编辑内容。此函数也用于旧点选入口。 */
export function annotationTarget(element: Element | null, limits: typeof BROWSER_ANNOTATION_LIMITS.target): BrowserAnnotationTarget | undefined {
  if (!element) return { kind: 'region' }
  const clean = (value: string | null, limit: number) => Array.from((value ?? '').slice(0, limit * 4).replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, ' ').trim()).slice(0, limit).join('')
  const text = (element: Element, limit: number) => {
    let remaining = 80, result = ''
    const walk = (node: Node, depth: number) => {
      if (--remaining < 0 || depth > 6 || result.length >= limit * 2) return
      if (node.nodeType === 3) { result += ' ' + clean(node.nodeValue, limit); return }
      if (node.nodeType !== 1) return
      const current = node as HTMLElement
      if (current.matches('input,textarea,select,option,script,style,template,noscript,iframe,[hidden],[aria-hidden="true"],[contenteditable]:not([contenteditable="false"])') || current.isContentEditable) return
      const style = getComputedStyle(current)
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || style.opacity === '0') return
      for (let child = node.firstChild; child && remaining > 0 && result.length < limit * 2; child = child.nextSibling) walk(child, depth + 1)
    }
    if (!element.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"])')) walk(element, 0)
    return clean(result, limit)
  }
  const selectorFor = (element: Element) => {
    const parts: string[] = []
    let current: Element | null = element
    for (let depth = 0; current && depth < 6; depth++, current = current.parentElement) {
      const tag = current.localName.toLowerCase()
      if (!/^[a-z][a-z0-9-]{0,63}$/.test(tag)) break
      const id = current.getAttribute('id')
      let part = tag
      const identified = id && /^[A-Za-z_][\w-]{0,79}$/.test(id)
      if (identified) part += '#' + id
      else {
        let index = 1, sibling = current.previousElementSibling
        while (sibling && index <= 256) { index++; sibling = sibling.previousElementSibling }
        if (!sibling) part += ':nth-child(' + index + ')'
      }
      if ([part, ...parts].join(' > ').length > limits.selector) break
      parts.unshift(part)
      if (identified) break
    }
    return parts.join(' > ')
  }
  const tag = element.localName.toLowerCase()
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(tag)) return
  const explicitRole = clean(element.getAttribute('role'), limits.role).split(' ')[0]
  const implicitRole = /^(h[1-6])$/.test(tag) ? 'heading' : ({ button: 'button', img: 'img', textarea: 'textbox', select: 'combobox' } as Record<string, string>)[tag] ?? (tag === 'a' && element.hasAttribute('href') ? 'link' : undefined)
  const role = /^[a-z][a-z0-9-]{0,63}$/.test(explicitRole) ? explicitRole : implicitRole
  const root = element.getRootNode() as Document | ShadowRoot
  const label = clean(element.getAttribute('aria-labelledby'), 256).split(' ').slice(0, 4).map(id => { const node = root.getElementById(id); return node ? text(node, limits.name) : '' }).join(' ')
  const name = clean(element.getAttribute('aria-label'), limits.name) || clean(label, limits.name) || (tag === 'img' ? clean(element.getAttribute('alt'), limits.name) : '') || text(element, limits.name)
  const selector = selectorFor(element)
  let path = selector, currentRoot = root
  for (let depth = 0; 'host' in currentRoot && depth < 3; depth++) {
    const host = currentRoot.host, next = selectorFor(host) + ' >>> ' + path
    if (next.length > limits.path) break
    path = next; currentRoot = host.getRootNode() as Document | ShadowRoot
  }
  const parent = element.parentElement
  const nearbyText = parent && parent !== document.body && parent !== document.documentElement ? text(parent, limits.nearbyText) : ''
  return { kind: 'element', tag, ...(role ? { role } : {}), ...(name ? { name } : {}), ...(selector ? { selector } : {}), ...(path && path !== selector ? { path } : {}), ...(nearbyText && nearbyText !== name ? { nearbyText } : {}) }
}

// 此函数只进入第三方页的隔离世界；参数和通知均不包含用户批注正文。
function pageRuntime(binding: string, createProperties: typeof annotationPropertyRuntime, fields: typeof ANNOTATION_PROPERTY_FIELDS, spaceState: typeof annotationSpaceState, describeTarget: typeof annotationTarget, targetLimits: typeof BROWSER_ANNOTATION_LIMITS.target) {
  const global = globalThis as any, emit = (value: unknown) => global[binding](JSON.stringify(value))
  const root = document.createElement('div')
  root.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;width:100vw!important;height:100vh!important;margin:0!important;padding:0!important;transform-origin:0 0!important;z-index:2147483647!important;pointer-events:none!important;'
  const shadow = root.attachShadow({ mode: 'closed' })
  shadow.innerHTML = '<style>[hidden]{display:none!important}*{box-sizing:border-box}.hit{position:absolute;inset:0;cursor:default;touch-action:none}.outline{position:absolute;border:1.5px solid #2f93ff;background:rgba(47,147,255,.06);pointer-events:none}.marker{position:absolute;width:26px;height:26px;margin:-13px 0 0 -13px;border:2px solid white;border-radius:8px;background:#2f93ff;color:white;font:600 12px/22px sans-serif;text-align:center;padding:0;cursor:pointer;pointer-events:auto;box-shadow:0 1px 4px #0004}.pin,.suspended .marker{pointer-events:none}.box{position:absolute;border:1px solid #2f93ff;background:transparent;pointer-events:none}</style>'
  const hit = document.createElement('div'), outline = document.createElement('div'), pin = document.createElement('div'), layer = document.createElement('div')
  hit.className = 'hit'; outline.className = 'outline'; pin.className = 'marker pin'; pin.setAttribute('role','status'); outline.hidden = true; pin.hidden = true
  shadow.append(layer, hit, outline, pin)
  let mountLayout = ''
  const mount = () => {
    const dialogs = [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')]
    const parent = dialogs.reverse().find(dialog => dialog.matches(':modal')) ?? document.fullscreenElement ?? document.documentElement
    if (root.parentElement !== parent) { parent.append(root); mountLayout = '' }
    if (parent === document.documentElement) { root.style.setProperty('transform','none','important'); return }
    const rect = parent.getBoundingClientRect()
    const layout = [rect.left,rect.top,rect.width,rect.height,getComputedStyle(parent).transform].join(',')
    if (mountLayout === layout) return
    mountLayout = layout
    // 模态弹窗属于特殊顶层；抵消其平移与缩放，仍按网页视口定位编号。
    root.style.setProperty('transform','none','important')
    const area = root.getBoundingClientRect(), sx = area.width/innerWidth, sy = area.height/innerHeight
    if (sx > 0 && sy > 0) root.style.setProperty('transform','matrix('+1/sx+',0,0,'+1/sy+','+-area.left/sx+','+-area.top/sy+')','important')
  }
  mount()
  const anchors = new Map<string, { element?: Element; rx: number; ry: number; x: number; y: number; width: number; height: number }>()
  const properties = createProperties(anchor => anchors.get(anchor)?.element, fields)
  let sequence = 0, active = false, paused = false, spaceHeld = false, selecting = false, region = false, dragging = false, hidden = false, start: { x: number; y: number } | null = null
  let tracked: string | null = null, lastPosition = '', alive = true, frame = 0
  let markers: { data: AnnotationGeometry; button: HTMLButtonElement; box: HTMLDivElement; position: string }[] = []
  const clamp = (n: number) => Math.max(0, Math.min(1, n))
  const geometry = (anchor: string) => {
    const a = anchors.get(anchor)
    if (!a) return null
    if (a.element && !a.element.isConnected) return null
    let r = a.element?.getBoundingClientRect() ?? { left: a.x - scrollX, top: a.y - scrollY, width: a.width, height: a.height }
    if (r.width <= 0 || r.height <= 0) {
      // 清空行内文本会收缩布局，但不应关闭它自己的编辑器；真正隐藏或移除仍失效。
      if (!a.element || !properties.hasEmptyText(anchor) || !a.element.getClientRects().length) return null
      const visibility = getComputedStyle(a.element).visibility
      if (visibility === 'hidden' || visibility === 'collapse') return null
      r = { left: r.left, top: r.top, width: r.width || a.width, height: r.height || a.height }
    }
    a.width = r.width; a.height = r.height
    return { x: r.left + r.width * a.rx, y: r.top + r.height * a.ry, left: r.left, top: r.top, width: r.width, height: r.height }
  }
  const place = (element: HTMLElement, r: { left: number; top: number; width: number; height: number }) => { element.style.left = r.left + 'px'; element.style.top = r.top + 'px'; element.style.width = r.width + 'px'; element.style.height = r.height + 'px' }
  const target = (x: number, y: number) => {
    root.style.setProperty('display', 'none', 'important')
    let element = document.elementFromPoint(x, y)
    root.style.removeProperty('display')
    while (element?.shadowRoot) { const child: Element | null = element.shadowRoot.elementFromPoint(x, y); if (!child || child === element) break; element = child }
    return element
  }
  const stop = (event: Event) => { event.preventDefault(); event.stopImmediatePropagation() }
  const key = (event: KeyboardEvent) => {
    if (!active || !event.isTrusted) return
    const held = spaceState(event, spaceHeld)
    if (held !== undefined) { spaceHeld = held; stop(event) }
  }
  const blur = () => { spaceHeld = false }
  addEventListener('keydown',key,true); addEventListener('keyup',key,true); addEventListener('blur',blur)
  // 工具栏与网页属于不同的原生视图；只在真实指针返回选取区时接回键盘。
  root.addEventListener('pointerenter', event => { if (active && selecting && event.isTrusted) emit({ type: 'focus' }) })
  // 小幅手抖仍算单击；超过容差后即保持框选，不因回拖切回元素选择。
  hit.addEventListener('pointermove', event => {
    if (!selecting || !event.isTrusted) return
    stop(event)
    if (start && (region || dragging || Math.hypot(event.clientX-start.x,event.clientY-start.y) >= 4)) {
      dragging = true
      outline.hidden = false
      place(outline, { left: Math.min(start.x, event.clientX), top: Math.min(start.y, event.clientY), width: Math.abs(event.clientX - start.x), height: Math.abs(event.clientY - start.y) })
    } else if (!region) { const r = target(event.clientX, event.clientY)?.getBoundingClientRect(); outline.hidden = !r; if (r) place(outline, r) }
  })
  hit.addEventListener('pointerdown', event => {
    stop(event)
    if (!selecting || !event.isTrusted || event.button !== 0) return
    start = { x: event.clientX, y: event.clientY }; dragging = false; hit.setPointerCapture(event.pointerId)
  })
  hit.addEventListener('pointerup', event => {
    stop(event)
    if (!selecting || !start || !event.isTrusted || event.button !== 0) return
    const began = start, area = region || dragging || Math.hypot(event.clientX-start.x,event.clientY-start.y) >= 4
    start = null; dragging = false
    const x = Math.max(0, Math.min(innerWidth, event.clientX)), y = Math.max(0, Math.min(innerHeight, event.clientY))
    const element = area ? undefined : target(x, y) ?? undefined
    let r = element?.getBoundingClientRect() ?? { left: Math.min(began.x, x), top: Math.min(began.y, y), width: Math.max(1,Math.abs(x - began.x)), height: Math.max(1,Math.abs(y - began.y)) }
    if (area && r.width < 4 && r.height < 4) r = { left: Math.max(0,x-12), top: Math.max(0,y-12), width: Math.min(24,innerWidth), height: Math.min(24,innerHeight) }
    if (r.width <= 0 || r.height <= 0) return
    const left = clamp(r.left / innerWidth), top = clamp(r.top / innerHeight), right = clamp((r.left+r.width) / innerWidth), bottom = clamp((r.top+r.height) / innerHeight)
    if (right <= left || bottom <= top) return
    const anchor = String(++sequence), px = area ? r.left + r.width / 2 : x, py = area ? r.top + r.height / 2 : y
    anchors.set(anchor, { element, rx: (px-r.left)/r.width, ry: (py-r.top)/r.height, x: r.left+scrollX, y: r.top+scrollY, width: r.width, height: r.height })
    tracked = anchor; lastPosition = ''; pin.style.left = px + 'px'; pin.style.top = py + 'px'; pin.hidden = hidden
    selecting = false; hit.style.pointerEvents = 'auto'; outline.hidden = true
    emit({ type: 'pick', selection: { anchor, rect: { x: left, y: top, width: right-left, height: bottom-top }, point: { x: clamp(px/innerWidth), y: clamp(py/innerHeight) }, target: describeTarget(element ?? null, targetLimits) } })
  })
  for (const type of ['click','dblclick','mousedown','mouseup','contextmenu','dragstart']) hit.addEventListener(type, stop)
  hit.addEventListener('pointercancel', () => { start = null; dragging = false; outline.hidden = true })
  const render = () => {
    if (!alive) return
    mount()
    for (const mark of markers) {
      const r = geometry(mark.data.anchor), visible = Boolean(r && !hidden && r.x >= 0 && r.y >= 0 && r.x <= innerWidth && r.y <= innerHeight)
      mark.button.hidden = !visible; mark.box.hidden = !visible
      if (!r || !visible) continue
      const position = JSON.stringify(r)
      if (position === mark.position) continue
      mark.position = position; mark.button.style.left = r.x + 'px'; mark.button.style.top = r.y + 'px'; place(mark.box, r)
    }
    if (tracked && anchors.get(tracked)?.element?.isConnected === false) {
      const anchor = tracked; tracked = null; outline.hidden = true; pin.hidden = true
      emit({ type: 'missing', anchor })
    }
    if (tracked) {
      const r = geometry(tracked), point = r && r.x >= 0 && r.y >= 0 && r.x <= innerWidth && r.y <= innerHeight ? { x: r.x/innerWidth, y: r.y/innerHeight } : null
      outline.hidden = hidden || !point; pin.hidden = hidden || !point || markers.some(mark => mark.data.anchor === tracked)
      if (r && point) { place(outline,r); pin.style.left = r.x + 'px'; pin.style.top = r.y + 'px' }
      const position = JSON.stringify(point)
      if (position !== lastPosition) { lastPosition = position; emit({ type: 'position', point }) }
    }
  }
  const tick = () => {
    if (!alive) return
    render()
    frame = requestAnimationFrame(tick)
  }
  global.__annotation = {
    properties,
    active(value: boolean) { active = value; if (!value) spaceHeld = false; else render() },
    suspend(value: boolean) { paused = value; layer.classList.toggle('suspended',value) },
    viewport() {
      const anchor = String(++sequence)
      anchors.set(anchor, { rx: .5, ry: .5, x: scrollX, y: scrollY, width: innerWidth, height: innerHeight })
      return { anchor, rect: { x: 0, y: 0, width: 1, height: 1 }, point: { x: .5, y: .5 }, target: { kind: 'region' } }
    },
    mode(value: boolean, area = false, block = false, number?: number) { selecting = value; region = area; start = null; dragging = false; outline.hidden = true; if (number !== undefined) { pin.textContent = String(number); pin.setAttribute('aria-label','正在批注 '+number) } hit.style.pointerEvents = value || block ? 'auto' : 'none' },
    hide(value: boolean) { hidden = value; layer.style.visibility = value ? 'hidden' : ''; outline.hidden = true; pin.hidden = true; render() },
    track(anchor: string | null, number: number | null) { tracked = anchor; lastPosition = ''; if (number !== null) { pin.textContent = String(number); pin.setAttribute('aria-label','正在批注 '+number) } if (!anchor) { outline.hidden = true; pin.hidden = true } render() },
    marks(items: AnnotationGeometry[]) {
      layer.replaceChildren()
      markers = items.map(data => {
        const button = document.createElement('button'), box = document.createElement('div')
        button.type = 'button'; button.className = 'marker'; box.className = 'box'; button.textContent = String(data.number); button.setAttribute('aria-label','编辑批注 '+data.number)
        button.addEventListener('pointerdown', event => { if (!paused) stop(event) })
        button.addEventListener('click', event => { if (paused) return; stop(event); if (event.isTrusted) emit({ type: 'marker', key: data.key }) })
        layer.append(box, button)
        return { data, button, box, position: '' }
      })
      // 标记在命中层上方，持续点选时仍能回到已有批注。
      shadow.append(layer)
      render()
    },
    dispose() { alive = false; removeEventListener('keydown',key,true); removeEventListener('keyup',key,true); removeEventListener('blur',blur); cancelAnimationFrame(frame); properties.dispose(); anchors.clear(); root.remove(); delete global.__annotation }
  }
  hit.style.pointerEvents = 'none'
  tick()
}
