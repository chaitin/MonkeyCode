/**
 * [INPUT]: 接收可见网页、可信工作台身份、设备语言、固定截图保存器和草稿回执。
 * [OUTPUT]: 原始批注查找与失效编辑明确报错、文字/属性草稿退出恢复、失效目标重选、选择态真实悬入接回键盘、独立可信编号兜底、截图写入剪贴板后的原生成功提示、工具条提示空间、可信预览回滚、目标证据保真及显式发送。
 * [POS]: 宿主编排实时页面与独立可信视图；只有显式工具条发送才请求既有聊天发送。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { randomUUID } from 'node:crypto'
import type { Rectangle, WebContents } from 'electron'
import { desktopPlatform } from '../../platform'
import type { BrowserAnnotationCapture, BrowserAnnotationCommand, BrowserAnnotationEvent, BrowserTarget } from '@monkeyai/host-bridge'
import { BROWSER_ANNOTATION_LIMITS as LIMITS, ErrorCode, type BrowserAnnotation } from '@monkeyai/protocol'
import type { WorkspaceOwner } from '../workbench-owner'
import { annotationRuntime, type AnnotationRuntime, type AnnotationSelection } from './annotation-runtime'
import { annotationCopy } from './annotation-copy'
import type { Locale } from '../locale'
import { AnnotationSurface, type AnnotationSurfaceAction, type AnnotationFeedback } from './annotation-surface'
import { annotationCaptureAnchor, captureBrowserAnnotation } from './annotations'
import { annotationPropertyText, type AnnotationProperties } from './annotation-properties'
import { markBrowserAnnotations, removeBrowserAnnotationMarkers } from './annotation-markers'

type Record = { capture: BrowserAnnotationCapture; annotation: BrowserAnnotation }
type Editor = { capture: BrowserAnnotationCapture; anchor: string; text: string; itemId?: string; number: number; properties?: AnnotationProperties | null; needsTarget?: boolean }
export class BrowserAnnotationSession {
  private runtime!: AnnotationRuntime
  private editor?: AnnotationSurface
  private pin?: AnnotationSurface
  private toolbar?: AnnotationSurface
  private records = new Map<string, Record>()
  private current?: Editor
  private editorCurrent?: Editor
  private editorActions = Promise.resolve()
  private propertyTexts = new Map<string, string>()
  private editorOffset = { x: 0, y: 0 }
  private draft?: Editor
  private bounds: Rectangle = { x: 0, y: 0, width: 0, height: 0 }
  private offset = { x: 0, y: 0 }
  private point = { x: .5, y: .5 }
  private editorHeight = 62
  private toolbarHeight = 58
  private active = false
  private visible = true
  private region = false
  private hidden = false
  private comparing = false
  private capturing = false
  private pointVisible = true
  private toolbarError: AnnotationFeedback = ''
  private nextNumber = 1
  private generation = 0
  private pending?: { requestId: string; resolve(error?: string): void }
  private disposed = false
  private deferredSync?: BrowserAnnotation[]
  get isDisposed() { return this.disposed }
  hasAnnotation(id: string, itemId: string) { return !this.disposed && Boolean(this.records.get(id)?.annotation.items.some(item => item.id === itemId)) }
  constructor(
    private owner: WorkspaceOwner,
    private scope: BrowserTarget,
    private contents: WebContents,
    private prepare: (capture: BrowserAnnotationCapture) => Promise<BrowserAnnotationCapture>,
    private notify: (event: BrowserAnnotationEvent) => void,
    private marker: (id: string, itemId: string) => void,
    private getLocale: () => Locale,
  ) {}
  async initialize() {
    this.runtime = await annotationRuntime(this.contents)
    this.runtime.onFocus = () => {
      if (this.active && this.visible && !this.current && !this.pending && !this.disposed && this.owner.isFocused()) this.contents.focus()
    }
    this.runtime.onPause = paused => { if (paused) this.pin?.hide(); else if (this.current) void this.showEditor(false).catch(() => {}) }
    this.runtime.onPosition = point => {
      if (!this.current) return
      this.pointVisible = point !== null
      if (point) { this.point = point; this.editor?.bounds(this.editorBounds()) }
      // 目标滚出视口后暂停浮层，回来后保留原输入而不是删除批注。
      if (!point) this.hideEditor()
      else if (this.visible && this.active && this.editorCurrent === this.current) void this.showEditor(false).catch(() => {})
    }
    this.runtime.onMissing = anchor => {
      this.editorActions = this.editorActions.then(() => this.reselect(anchor)).catch(error => this.showToolbar(this.error(error)).catch(() => this.stop()))
    }
    this.runtime.onDispose = () => this.dispose()
  }
  private emit(event: Omit<Extract<BrowserAnnotationEvent, { type: 'state' }>, keyof BrowserTarget>): void
  private emit(event: { type: 'captured' }): void
  private emit(event: { type: 'save'; requestId: string; capture: BrowserAnnotationCapture; annotation: BrowserAnnotation } | { type: 'discard' | 'send'; requestId: string; ids: string[] }): void
  private emit(event: any) { if (!this.disposed && !this.owner.isDestroyed()) this.notify({ ...this.scope, ...event }) }
  async command(command: BrowserAnnotationCommand) {
    if (this.disposed) return
    if (command.type === 'result') { if (this.pending?.requestId === command.requestId) this.pending.resolve(command.error); return }
    if (command.type === 'stop') { if (!this.pending) await this.editorActions; this.stop(); return }
    if (command.type === 'start') {
      if (this.pending) return
      this.region = command.region === true
      this.toolbarError = ''
      this.runtime.setActive(true)
      this.active = true
      await this.showToolbar()
      this.emit({ type: 'state', active: true })
      if (this.draft && !this.draft.needsTarget) {
        const current = this.current = this.draft; this.draft = undefined
        this.point = current.capture.point ?? { x: .5, y: .5 }
        this.pointVisible = true
        await this.runtime.propertyAction('resume',current.anchor)
        if (this.current !== current || !this.active || this.disposed) return
        if (current.properties) current.properties = await this.runtime.properties(current.anchor)
        if (this.current !== current || !this.active || this.disposed) return
        await this.runtime.track(current.anchor,current.number); await this.showEditor(true)
      }
      else { if (this.owner.isFocused()) this.contents.focus(); this.choose() }
    } else if (command.type === 'edit') {
      const record = this.records.get(command.id)
      if (record && command.annotation) record.annotation = command.annotation
      const item = record?.annotation.items.find(value => value.id === command.itemId)
      if (!record || !item) throw new Error(ErrorCode.annotationTargetGone)
      if (this.pending) throw new Error(ErrorCode.annotationSavingBusy)
      const anchor = annotationCaptureAnchor(this.contents, command.id, item.point)
      if (!anchor) throw new Error(ErrorCode.annotationTargetGone)
      this.generation++; this.runtime.cancelPick(); this.runtime.setActive(true); this.active = true
      this.current = { capture: { ...record.capture, rect: item.rect, point: item.point, target: item.target }, anchor, text: this.propertyTexts.get(item.id) ?? item.text, itemId: item.id, number: item.number }
      this.editorOffset = { x: 0, y: 0 }
      this.point = item.point ?? { x: item.rect.x, y: item.rect.y }
      this.pointVisible = true
      await this.runtime.track(anchor,item.number); await this.showToolbar(); await this.showEditor(true)
      this.emit({ type: 'state', active: true })
    }
  }
  layout(bounds: Rectangle) {
    this.bounds = bounds
    if (this.active && this.visible) {
      this.toolbar?.bounds(this.toolbarBounds())
      if (this.current) { this.editor?.bounds(this.editorBounds()); this.pin?.bounds(this.pinBounds()) }
    }
  }
  visibility(visible: boolean) {
    this.visible = visible
    if (!visible) {
      if (!this.pending) this.generation++
      this.runtime.cancelPick(); this.runtime.setActive(false); this.hideEditor(); this.toolbar?.hide()
    } else if (this.active && !this.disposed) {
      try { this.runtime.setActive(true) } catch { this.stop(); return }
      void this.showToolbar().then(() => this.current ? this.showEditor(false) : this.choose()).catch(() => this.stop())
    }
  }
  private toolbarBounds(): Rectangle {
    const width = Math.min(this.bounds.width, 356 * this.zoom()), height = Math.min(this.bounds.height, this.toolbarHeight * this.zoom())
    return this.clamp({ x: this.bounds.x+(this.bounds.width-width)/2+this.offset.x, y: this.bounds.y+this.bounds.height-height-16*this.zoom()+this.offset.y, width, height })
  }
  private editorBounds(): Rectangle {
    const zoom = this.zoom(), width = Math.min(this.bounds.width, 336*zoom), height = Math.min(this.bounds.height, this.editorHeight*zoom)
    const x = this.bounds.x+this.point.x*this.bounds.width, y = this.bounds.y+this.point.y*this.bounds.height
    return this.clamp({ x: x+10*zoom+this.editorOffset.x, y: (y+14*zoom+height <= this.bounds.y+this.bounds.height ? y+14*zoom : y-height-14*zoom)+this.editorOffset.y, width, height })
  }
  private pinBounds(): Rectangle {
    const size = Math.min(42*this.zoom(),this.bounds.width,this.bounds.height)
    return this.clamp({ x: this.bounds.x+this.point.x*this.bounds.width-size/2, y: this.bounds.y+this.point.y*this.bounds.height-size/2, width: size, height: size })
  }
  private hideEditor() { this.editor?.hide(); this.pin?.hide() }
  private clamp(r: Rectangle): Rectangle {
    return { x: Math.round(Math.max(this.bounds.x,Math.min(this.bounds.x+this.bounds.width-r.width,r.x))), y: Math.round(Math.max(this.bounds.y,Math.min(this.bounds.y+this.bounds.height-r.height,r.y))), width: Math.max(1,Math.round(r.width)), height: Math.max(1,Math.round(r.height)) }
  }
  async sync(annotations: BrowserAnnotation[]) {
    if (this.disposed) return
    if (this.pending) { this.deferredSync = annotations; return }
    const byId = new Map(annotations.map(annotation => [annotation.id,annotation]))
    const removed: string[] = []
    for (const [id, record] of this.records) {
      const annotation = byId.get(id)
      if (!annotation) { await this.clearProperties(record); this.records.delete(id); removed.push(id) }
      else { const removedItems = record.annotation.items.filter(item => !annotation.items.some(next => next.id === item.id)); if (removedItems.length) await this.clearProperties({ ...record, annotation: { ...record.annotation, items: removedItems } }); record.annotation = annotation; await markBrowserAnnotations(this.contents,annotation,itemId => this.marker(id,itemId)) }
    }
    if (removed.length) await removeBrowserAnnotationMarkers(this.contents,removed)
    if (!this.pending) await this.showToolbar()
  }
  private async clearProperties(record: Record) {
    for (const item of record.annotation.items) {
      const anchor = annotationCaptureAnchor(this.contents,record.annotation.id,item.point)
      if (anchor) await this.runtime.propertyAction('remove',anchor)
      this.propertyTexts.delete(item.id)
    }
  }
  private async flushSync() {
    const annotations = this.deferredSync; this.deferredSync = undefined
    if (annotations) await this.sync(annotations)
  }
  private zoom() { return this.owner.webContents.getZoomFactor() }
  private count() { return [...this.records.values()].reduce((sum, record) => sum+record.annotation.items.length, 0) }
  private async showToolbar(error?: AnnotationFeedback, notice?: AnnotationFeedback) {
    if (error !== undefined) this.toolbarError = error
    if (!this.active || !this.visible || this.disposed) return
    this.toolbar ??= new AnnotationSurface(this.owner.id, 'toolbar', event => { void this.toolbarAction(event).catch(error => this.showToolbar(this.error(error)).catch(() => this.stop())) }, this.getLocale, this.owner.webContents)
    await this.toolbar.show(this.toolbarBounds(), { count: this.count(), hidden: this.hidden, busy: Boolean(this.pending) || this.capturing, error: this.toolbarError, ...(notice !== undefined ? { notice } : {}) }, false, this.zoom())
  }
  private async showEditor(focus: boolean, error?: AnnotationFeedback) {
    if (!this.current || !this.active || !this.visible || !this.pointVisible || this.disposed) return
    this.editor ??= new AnnotationSurface(this.owner.id, 'editor', event => { this.editorActions = this.editorActions.then(() => this.editorAction(event)).catch(error => this.showEditor(false,this.error(error)).catch(() => this.stop())) }, this.getLocale, this.owner.webContents)
    const current = this.current
    // 网页样式或顶层弹窗不能盖住正在编辑的编号；截图仍只捕获原网页。
    this.pin ??= new AnnotationSurface(this.owner.id,'marker',() => {},this.getLocale)
    if (!this.hidden && !this.comparing && !this.runtime.isPaused) await this.pin.show(this.pinBounds(),{ number: current.number },false,this.zoom())
    if (this.current !== current || !this.active || !this.visible || !this.pointVisible || this.disposed) { this.pin.hide(); return }
    await this.editor.show(this.editorBounds(), { ...(focus ? { text: current.text } : {}), anchor: current.anchor, properties: current.properties, maxHeight: this.bounds.height / this.zoom(), number: current.number, editing: Boolean(current.itemId), busy: Boolean(this.pending), ...(error !== undefined ? { error } : {}) }, focus, this.zoom())
    if (focus && this.current === current) this.editorCurrent = current
  }
  private choose() {
    if (!this.active || !this.visible || this.current || this.pending || this.disposed) return
    const generation = ++this.generation
    void this.runtime.pick(this.region,this.nextNumber).then(async selection => {
      if (generation !== this.generation || this.disposed || !this.active || !this.visible) return
      if (!selection) { this.stop(); return }
      await this.open(selection, generation)
    }).catch(error => { if (generation === this.generation && !this.disposed) { void this.showToolbar(this.error(error)).catch(() => this.stop()); this.choose() } })
  }
  private async reselect(anchor: string) {
    const current = this.current
    if (!current || current.anchor !== anchor || !this.active || this.disposed) return
    if (current.itemId) { await this.showEditor(true,{ key: 'missingOriginal' }); return }
    // 旧元素的属性只转成说明，不自动套用到用户下一次选择的新元素。
    const text = annotationPropertyText(current.text,current.properties,this.getLocale())
    await this.runtime.propertyAction('remove',anchor)
    if (this.current !== current || !this.active || this.disposed) return
    this.draft = { ...current, text, properties: undefined, needsTarget: true }
    this.current = undefined; this.editorCurrent = undefined; this.hideEditor()
    await this.runtime.track(null)
    await this.showToolbar({ key: 'pickAgain' })
    if (this.visible && this.owner.isFocused()) this.contents.focus()
    this.choose()
  }
  private async open(selection: AnnotationSelection, generation: number) {
    const capture = await this.prepare({ ...await captureBrowserAnnotation(this.contents, selection.rect, selection.point, selection.anchor), target: selection.target })
    if (generation !== this.generation || this.disposed || !this.active || !this.visible) return
    const needsTarget = this.draft?.needsTarget
    this.current = { capture, anchor: selection.anchor, text: this.draft?.text ?? '', number: this.nextNumber }; this.draft = undefined
    if (needsTarget) await this.showToolbar('')
    this.editorOffset = { x: 0, y: 0 }
    this.point = selection.point
    this.pointVisible = true
    await this.runtime.track(selection.anchor,this.current.number)
    await this.showEditor(true, '')
  }
  private request(type: 'save', record: Record): Promise<string | undefined>
  private request(type: 'discard' | 'send', ids: string[]): Promise<string | undefined>
  private request(type: 'save' | 'discard' | 'send', value: Record | string[]) {
    return new Promise<string | undefined>(resolve => {
      const requestId = randomUUID()
      this.pending = { requestId, resolve: error => { if (this.pending?.requestId === requestId) { this.pending = undefined; resolve(error) } } }
      if (type === 'save') { const record = value as Record; this.emit({ type, requestId, ...record }) }
      else this.emit({ type, requestId, ids: value as string[] })
    })
  }
  private async editorAction(event: AnnotationSurfaceAction) {
    if (event.type === 'failed') { this.stop(); return }
    if (event.type === 'resize' && Number.isFinite(event.height)) { this.editorHeight = Math.max(60,Math.min(420,event.height!)); if (this.current) this.editor?.bounds(this.editorBounds()); return }
    if (this.pending || !this.active || !this.current || event.anchor && event.anchor !== this.current.anchor) return
    if (typeof event.text === 'string' && event.text.length <= 4000) this.current.text = event.text
    if (event.type === 'move' && Number.isFinite(event.dx) && Number.isFinite(event.dy)) {
      this.editorOffset.x += Math.max(-1000,Math.min(1000,event.dx!)); this.editorOffset.y += Math.max(-1000,Math.min(1000,event.dy!)); this.editor?.bounds(this.editorBounds()); return
    }
    if (event.type === 'properties-open' || event.type === 'properties-change') {
      const current = this.current
      if (event.type === 'properties-change' && (!event.values || typeof event.values !== 'object' || Array.isArray(event.values))) return
      const properties = await this.runtime.properties(current.anchor,event.type === 'properties-change' ? event.values : undefined)
      if (this.current !== current || !this.active) return
      current.properties = properties; await this.showEditor(false,''); return
    }
    if (event.type === 'text') return
    if (event.type === 'cancel') {
      await this.runtime.propertyAction('rollback',this.current.anchor); this.current.properties = await this.runtime.properties(this.current.anchor)
      if (!this.current.itemId && this.current.text) this.draft = this.current
      this.current = undefined; this.editorCurrent = undefined; this.hideEditor(); await this.runtime.track(null); this.contents.focus(); this.choose(); return
    }
    if (event.type !== 'save' && event.type !== 'delete') return
    const current = this.current
    const text = annotationPropertyText(typeof event.text === 'string' ? event.text : current.text,current.properties,this.getLocale())
    if (event.type === 'save' && (!text || Array.from(text).length > LIMITS.text)) { await this.showEditor(false,{ key: 'textLimit', limit: LIMITS.text }); return }
    const previous = this.records.get(current.capture.id)?.annotation
    const item = { id: current.itemId ?? randomUUID(), number: current.number, text, rect: current.capture.rect, point: current.capture.point, ...(current.capture.target ? { target: current.capture.target } : {}) }
    const items = event.type === 'delete' ? previous?.items.filter(value => value.id !== current.itemId) ?? [] : current.itemId ? previous?.items.map(value => value.id === current.itemId ? item : value) ?? [item] : [...(previous?.items ?? []),item]
    const annotation: BrowserAnnotation = { version: 1, id: current.capture.id, url: current.capture.url, title: current.capture.title, capturedAt: current.capture.capturedAt, width: current.capture.width, height: current.capture.height, baseUri: current.capture.baseUri, items }
    const generation = this.generation
    const record = { capture: current.capture, annotation }
    const result = items.length ? this.request('save',record) : this.request('discard',[current.capture.id])
    await Promise.all([this.showEditor(false,''),this.showToolbar()])
    const error = await result
    if (generation !== this.generation || this.disposed || !this.active || this.current !== current) return
    if (error) { await this.flushSync(); await this.showEditor(false,error); await this.showToolbar(); return }
    if (event.type === 'save') {
      await this.runtime.propertyAction('checkpoint',current.anchor)
      if (current.properties?.changes.length) this.propertyTexts.set(item.id,event.text ?? current.text)
    } else { await this.runtime.propertyAction('remove',current.anchor); this.propertyTexts.delete(item.id) }
    if (items.length) {
      this.records.set(annotation.id,record)
      await markBrowserAnnotations(this.contents, annotation, itemId => this.marker(annotation.id,itemId))
    } else { this.records.delete(annotation.id); await removeBrowserAnnotationMarkers(this.contents,[annotation.id]) }
    await this.flushSync()
    if (!current.itemId) this.nextNumber++
    this.current = undefined; this.hideEditor(); await this.runtime.track(null); await this.showToolbar()
    this.contents.focus(); this.choose()
  }
  private async toolbarAction(event: AnnotationSurfaceAction) {
    if (event.type === 'resize' && Number.isFinite(event.height)) { this.toolbarHeight = Math.max(58,Math.min(180,event.height!)); this.toolbar?.bounds(this.toolbarBounds()); return }
    if (event.type === 'failed') { this.stop(); return }
    if (this.pending || !this.active || this.capturing && event.type !== 'close') return
    if (event.type === 'move' && Number.isFinite(event.dx) && Number.isFinite(event.dy)) {
      this.offset.x += Math.max(-1000,Math.min(1000,event.dx!)); this.offset.y += Math.max(-1000,Math.min(1000,event.dy!)); this.toolbar?.bounds(this.toolbarBounds()); return
    }
    if (event.type === 'home') { this.offset = { x: 0, y: 0 }; this.toolbar?.bounds(this.toolbarBounds()); return }
    if (event.type === 'visibility') { this.hidden = !this.hidden; await this.runtime.hide(this.hidden); if (this.hidden) this.pin?.hide(); else await this.showEditor(false); await this.showToolbar(); return }
    if (event.type === 'compare-start') { this.comparing = true; this.pin?.hide(); await this.runtime.propertyPreview(false); await this.runtime.visuals(true); return }
    if (event.type === 'compare-end') { this.comparing = false; await this.runtime.propertyPreview(true); await this.runtime.visuals(this.hidden); await this.showEditor(false); return }
    if (event.type === 'close') { await this.editorActions; this.stop(); this.owner.webContents.focus(); return }
    if (event.type === 'discard' || event.type === 'cancel-discard') { await this.toolbar?.update({ confirm: event.type === 'discard' }); return }
    if (event.type === 'capture') {
      this.capturing = true
      const generation = this.generation
      try {
        await this.showToolbar('', '')
        const image = await this.contents.capturePage()
        if (generation !== this.generation || this.disposed || !this.active || !this.visible) return
        if (image.isEmpty()) throw new Error('annotation_empty_capture')
        await desktopPlatform().writeClipboardImage(image.toPNG())
        if (generation === this.generation && !this.disposed && this.active && this.visible) {
          await this.showToolbar('', { key: 'copied' })
          this.emit({ type: 'captured' })
        }
      } catch { throw new Error('annotation_clipboard_failed') }
      finally { this.capturing = false; await this.showToolbar() }
      return
    }
    if (event.type === 'send' && this.draft?.needsTarget) { await this.showToolbar({ key: 'saveTarget' }); return }
    const ids = [...this.records.keys()]
    if (!ids.length) return
    if (event.type === 'send' && event.addOnly) { this.stop(); this.owner.webContents.focus(); return }
    if (event.type !== 'send' && event.type !== 'confirm-discard') return
    if (event.type === 'send' && (this.current?.text.trim() || this.current?.properties?.changes.length)) { await this.showEditor(true,{ key: 'finishEdit' }); return }
    const generation = ++this.generation
    this.runtime.cancelPick()
    const result = this.request(event.type === 'send' ? 'send' : 'discard',ids)
    await Promise.all([this.showToolbar(),this.showEditor(false)])
    const error = await result
    if (generation !== this.generation || this.disposed) return
    if (error) { await this.flushSync(); await this.showToolbar(error); await this.showEditor(false); this.choose(); return }
    for (const id of ids) { const record = this.records.get(id); if (record) await this.clearProperties(record); this.records.delete(id) }
    await removeBrowserAnnotationMarkers(this.contents,ids)
    await this.flushSync()
    await this.toolbar?.update({ confirm: false })
    if (event.type === 'send') { this.stop(); this.owner.webContents.focus() }
    else { this.current = undefined; this.draft = undefined; this.hideEditor(); await this.runtime.track(null); await this.showToolbar(); this.choose() }
  }
  stop() {
    this.generation++; this.active = false; this.comparing = false
    if (this.current && (this.current.text || this.current.properties?.changes.length)) {
      this.draft = this.current
      void this.runtime?.propertyAction('suspend',this.current.anchor).catch(() => {})
    }
    this.current = undefined; this.editorCurrent = undefined; this.runtime?.cancelPick(); this.runtime?.setActive(false)
    void this.runtime?.track(null).catch(() => {})
    this.hideEditor(); this.toolbar?.hide()
    this.pending?.resolve(annotationCopy[this.getLocale()].paused)
    this.emit({ type: 'state', active: false })
  }
  private error(error: unknown): AnnotationFeedback {
    if (!(error instanceof Error)) return { key: 'operationFailed' }
    if (error.message === ErrorCode.annotationPageOperationFailed) return { key: 'pageOperationFailed' }
    if (error.message === 'annotation_viewport_missing') return { key: 'captureFailed' }
    if (error.message.startsWith('annotation_invalid_property:')) return { key: 'invalidProperty', field: error.message.slice('annotation_invalid_property:'.length) }
    if (error.message === 'annotation_clipboard_failed') return { key: 'retryCapture' }
    return error.message.slice(0,1024)
  }
  dispose() {
    if (this.disposed) return
    this.stop(); this.disposed = true; this.editor?.dispose(); this.pin?.dispose(); this.toolbar?.dispose(); this.records.clear(); this.draft = undefined
  }
}
