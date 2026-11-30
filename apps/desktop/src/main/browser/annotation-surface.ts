/**
 * [INPUT]: 依赖平台 NativeView、固定应用 HTML、设备语言、十语词表、可信工作台主题和当前编辑状态。
 * [OUTPUT]: 随设备切换语言与主题的输入条、属性面板及工具条；属性输入即时上报并刷新保存状态，保留独立编号、画面复制反馈和悬浮提示，最小 binding 转交真实用户动作。
 * [POS]: 不加载远程资源、不提供 preload 或完整宿主桥，两代 Electron 共用。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { randomUUID } from 'node:crypto'
import { nativeTheme, type Rectangle, type WebContents } from 'electron'
import { desktopPlatform, type NativeView } from '../../platform'
import { ANNOTATION_PROPERTY_FIELDS, type AnnotationProperties, type AnnotationPropertyField } from './annotation-properties'
import { desktopLanguageDirection, type DesktopLocale } from '@monkeyai/protocol/desktop-locale'
import { annotationCopy, annotationFieldLabel, type AnnotationMessage } from './annotation-copy'

export type AnnotationFeedback = string | { key: AnnotationMessage; limit?: number; field?: string }
function surfaceLanguage(locale: DesktopLocale) {
  const copy = annotationCopy[locale]
  const labels = Object.fromEntries(ANNOTATION_PROPERTY_FIELDS.map(field => [field.key, annotationFieldLabel(field.key, copy)]))
  return { locale, direction: desktopLanguageDirection(locale), copy, labels }
}
export interface AnnotationSurfaceState { text?: string; number?: number; editing?: boolean; busy?: boolean; error?: AnnotationFeedback; notice?: AnnotationFeedback; count?: number; hidden?: boolean; confirm?: boolean; anchor?: string; properties?: AnnotationProperties | null; maxHeight?: number }
export interface AnnotationSurfaceAction { type: string; text?: string; dx?: number; dy?: number; height?: number; addOnly?: boolean; anchor?: string; values?: Record<string, string> }
export class AnnotationSurface {
  readonly view: NativeView
  private contextId = 0
  private binding = 'annotation_surface_' + randomUUID().replaceAll('-', '')
  private disposed = false
  private visibilityGeneration = 0
  private ready: Promise<void>
  private themeGeneration = 0
  private stopFollowingPrefs?: () => void
  constructor(ownerId: number, kind: 'editor' | 'toolbar' | 'marker', private notify: (event: AnnotationSurfaceAction) => void, getLocale: () => DesktopLocale, themeOwner?: WebContents) {
    this.view = desktopPlatform().createView(ownerId, 'annotation-surface-' + randomUUID(), { detachWhenHidden: true })
    this.view.setBackgroundColor('#00000000')
    const contents = this.view.webContents
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-navigate', event => event.preventDefault())
    contents.on('will-redirect', event => event.preventDefault())
    contents.debugger.on('message', (_event, method, params: { name?: string; payload?: string; executionContextId?: number }) => {
      if (this.disposed || method !== 'Runtime.bindingCalled' || params.name !== this.binding || params.executionContextId !== this.contextId || typeof params.payload !== 'string' || params.payload.length > 20000) return
      try {
        const value = JSON.parse(params.payload) as AnnotationSurfaceAction
        if (value && typeof value.type === 'string') this.notify(value)
      } catch { /* 独立可信视图的无效事件不执行任何动作。 */ }
    })
    this.ready = (async () => {
      await contents.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(surfaceHtml(kind)))
      if (this.disposed) return
      contents.debugger.attach('1.3')
      const { frameTree } = await contents.debugger.sendCommand('Page.getFrameTree') as { frameTree: { frame: { id: string } } }
      const world = await contents.debugger.sendCommand('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: this.binding }) as { executionContextId: number }
      this.contextId = world.executionContextId
      await contents.debugger.sendCommand('Runtime.enable')
      await contents.debugger.sendCommand('Runtime.addBinding', { name: this.binding, executionContextId: this.contextId })
      let locale = getLocale()
      const args = [this.binding, kind, ANNOTATION_PROPERTY_FIELDS, surfaceLanguage(locale)]
      const result = await contents.debugger.sendCommand('Runtime.evaluate', { contextId: this.contextId, expression: '(' + surfaceRuntime.toString() + ')(' + args.map(arg => JSON.stringify(arg)).join(',') + ')' })
      if (result.exceptionDetails) throw new Error('Annotation surface initialization failed')
      const { onPrefsChanged } = await import('../prefs')
      if (this.disposed) return
      const refreshLanguage = async () => {
        const next = getLocale()
        if (locale === next || this.disposed) return
        locale = next
        await contents.debugger.sendCommand('Runtime.evaluate', { contextId: this.contextId, expression: 'globalThis.__annotationSurface.language(' + JSON.stringify(surfaceLanguage(next)) + ')' })
      }
      const refreshTheme = () => { void this.applyTheme(themeOwner).catch(() => {}) }
      const unsubscribe = onPrefsChanged((_next, patch) => {
        if (Object.hasOwn(patch, 'locale')) void refreshLanguage().catch(() => {})
        if (kind !== 'marker' && ['theme', 'accent', 'customAccent'].some(key => Object.hasOwn(patch, key))) refreshTheme()
      })
      if (kind !== 'marker') nativeTheme.on('updated', refreshTheme)
      this.stopFollowingPrefs = () => { unsubscribe(); if (kind !== 'marker') nativeTheme.off('updated', refreshTheme) }
      await refreshLanguage()
      if (kind !== 'marker') await this.applyTheme(themeOwner)
    })()
    void this.ready.catch(() => { if (!this.disposed) this.notify({ type: 'failed' }) })
  }
  private async applyTheme(owner?: WebContents) {
    const generation = ++this.themeGeneration
    const scheme = nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
    const variables: Record<string, string> = owner && !owner.isDestroyed()
      ? await owner.executeJavaScript('(' + applicationTheme.toString() + ')()') : {}
    if (this.disposed || generation !== this.themeGeneration) return
    await this.view.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] })
    if (this.disposed || generation !== this.themeGeneration) return
    await this.view.webContents.debugger.sendCommand('Runtime.evaluate', { contextId: this.contextId, expression: 'Object.entries(' + JSON.stringify(variables) + ').forEach(([name,value])=>document.documentElement.style.setProperty(name,value))' })
  }
  async update(state: AnnotationSurfaceState) {
    await this.ready
    if (this.disposed) return
    await this.view.webContents.debugger.sendCommand('Runtime.evaluate', { contextId: this.contextId, expression: 'globalThis.__annotationSurface.update(' + JSON.stringify(state) + ')' })
  }
  async show(bounds: Rectangle, state: AnnotationSurfaceState, focus = false, zoom = 1) {
    const generation = ++this.visibilityGeneration
    await this.ready
    if (this.disposed || generation !== this.visibilityGeneration) return
    this.view.webContents.setZoomFactor(zoom)
    // 内容更新会回传新高度，不能再用调用时的旧边界覆盖。
    this.bounds(bounds)
    await this.update(state)
    if (this.disposed || generation !== this.visibilityGeneration) return
    this.view.setVisible(true)
    if (focus) {
      this.view.webContents.focus()
      await this.view.webContents.debugger.sendCommand('Runtime.evaluate', { contextId: this.contextId, expression: 'globalThis.__annotationSurface.focus()' })
    }
  }
  bounds(bounds: Rectangle) { if (!this.disposed) { this.view.setBounds(bounds); this.view.setBorderRadius(0) } }
  hide() { this.visibilityGeneration++; if (!this.disposed) this.view.setVisible(false) }
  dispose() { if (this.disposed) return; this.disposed = true; this.stopFollowingPrefs?.(); this.view.dispose() }
}
// 只在可信应用页面读取；不把被批注网页的样式或脚本带入浮层。
async function applicationTheme(): Promise<Record<string, string>> {
  // 偏好广播后等待布局阶段写完根节点；隐藏工作台用超时兜底，不阻塞浮层创建。
  await new Promise<void>(resolve => {
    const timer = setTimeout(resolve, 100)
    requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); resolve() }))
  })
  const style = getComputedStyle(document.documentElement)
  const mapping: Record<string, string> = {
    '--popover': '--popover', '--popover-foreground': '--popover-foreground',
    '--muted': '--muted', '--muted-foreground': '--muted-foreground',
    '--border': '--border', '--input': '--input', '--ring': '--ring',
    '--primary': '--primary', '--primary-foreground': '--primary-foreground',
    '--primary-hover': '--primary-hover', '--selection-foreground': '--primary-text',
    '--hover': '--accent', '--active': '--accent', '--selection': '--accent',
  }
  const context = document.createElement('canvas').getContext('2d')!
  const result: Record<string, string> = {}
  for (const [name, source] of Object.entries(mapping)) {
    let value = style.getPropertyValue(source).trim()
    if (!value) continue
    if (name === '--input' && value === 'transparent') value = style.getPropertyValue('--border').trim()
    // 将应用已解析的颜色落成两代内核都能读取的 sRGB，不复制 oklch 或运行时 var 表达式。
    context.clearRect(0, 0, 1, 1); context.fillStyle = value; context.fillRect(0, 0, 1, 1)
    const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data
    result[name] = 'rgba(' + [r, g, b, a! / 255].join(',') + ')'
  }
  return result
}
function surfaceHtml(kind: 'editor' | 'toolbar' | 'marker') {
  const icon = (path: string) => '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + path + '</svg>'
  const button = (action: string, label: AnnotationMessage, path: string, extra = '') => '<button type="button" data-action="' + action + '" data-label="' + label + '" data-hint="' + label + '" ' + extra + '>' + icon(path) + '</button>'
  const camera = '<path d="M5 6h3l2-3h4l2 3h3a2 2 0 0 1 2 2v11H3V8a2 2 0 0 1 2-2Z"/><circle cx="12" cy="12" r="3.5"/>'
  const eye = '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>'
  const close = '<path d="m6 6 12 12M6 18 18 6"/>'
  const send = '<path d="m5 12 7-7 7 7M12 5v15"/>'
  const content = kind === 'marker' ? '<div class="shell marker-badge" id="marker-number" role="status" data-label="marker"></div>' : kind === 'editor'
    ? '<form class="shell editor" data-label="editor"><div class="input-row">' + button('options','editProperties','<path d="M4 7h5m4 0h7M4 17h9m4 0h3"/><circle cx="11" cy="7" r="2"/><circle cx="15" cy="17" r="2"/>','id="options" aria-expanded="false"') + '<textarea id="text" rows="1" data-label="annotationText" dir="auto" maxlength="4000"></textarea>' + button('save','save',send,'class="primary save"') + '</div><div id="editor-menu" hidden><div class="property-heading"><code id="element-tag"></code><button type="button" id="editor-drag" data-action="editor-drag" data-label="propertyPanel" data-hint="dragProperty">⠿</button></div><div id="property-fields">' + propertyFieldsHtml() + '</div><p id="properties-unavailable" hidden data-copy="regionHint"></p><div class="property-footer"><button data-action="cancel" type="button" class="property-cancel" data-copy="cancel"></button><button data-action="delete" type="button" id="delete" data-copy="deleteAnnotation"></button></div></div><p id="error" role="alert" hidden></p></form>'
    : '<div class="shell toolbar"><nav data-label="toolbar">' + button('drag','moveToolbar','<path d="M8 7h.01M8 12h.01M8 17h.01M15 7h.01M15 12h.01M15 17h.01"/>','id="drag"') + '<span id="count"><span class="caption"><span data-copy="active"></span> · </span><span id="total">0</span></span><span class="actions">' +
      button('capture','capture',camera) + button('visibility','hideMarkers',eye,'id="visibility" aria-pressed="false"') +
      button('compare','compare','<path d="M12 3v18M9 5H4v14h5M15 5h5v14h-5"/>') +
      button('discard','discardAll','<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7"/>') + '<i></i>' +
      '<button type="button" data-action="send" class="primary" id="send" data-label="sendHint" data-hint="sendHint" data-copy="send"></button>' + '</span><span id="confirm" hidden><span data-copy="confirmDiscard"></span><button type="button" data-action="confirm-discard" data-copy="discard"></button><button type="button" data-action="cancel-discard" data-copy="keep"></button></span>' +
      button('close','close',close) + '</nav><p id="error" role="alert" hidden></p><p id="notice" role="status" hidden></p></div><div id="toolbar-tooltip" role="tooltip" hidden></div>'
  return '<!doctype html><html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; form-action \'none\'; base-uri \'none\'"><title></title><style>' + SURFACE_CSS + '</style>' + content + '</html>'
}
function propertyFieldsHtml() {
  const control = (field: AnnotationPropertyField) => {
    const input = field.kind === 'font' || field.kind === 'weight'
      ? '<select data-property="' + field.key + '"></select>'
      : '<input data-property="' + field.key + '" type="text" maxlength="' + (field.key === 'text' ? 2000 : 200) + '"' + (field.kind === 'number' ? ' inputmode="decimal"' : '') + '>'
    return '<span class="property-control">' + (field.kind === 'color' ? '<input class="color-swatch" type="color" data-color="' + field.key + '">' : '') + input + (field.unit ? '<span class="property-unit" data-unit="' + field.key + '">px</span>' : '') + '</span>'
  }
  let html = ''
  for (const field of ANNOTATION_PROPERTY_FIELDS.filter(item => !item.group)) {
    html += '<div class="property-row' + (['font-family','border-radius','width'].includes(field.key) ? ' property-section' : '') + '"><span class="property-label" data-field="' + field.key + '"></span>'
    if (field.key === 'width') html += '<button type="button" data-action="aspect" id="aspect" data-label="aspect" data-hint="aspect" aria-pressed="false"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5"><path d="m9 15 6-6M8 16l-2 2a4 4 0 0 1-6-6l5-5a4 4 0 0 1 6 0m2 10a4 4 0 0 0 6 0l5-5a4 4 0 0 0-6-6l-2 2"/></svg></button>'
    html += control(field) + '</div>'
  }
  for (const group of ['padding','margin']) html += '<div class="property-row spacing-row"><button type="button" class="spacing-label" data-action="spacing-' + group + '" aria-expanded="false"><span data-field="' + group + '"></span> <span>›</span></button><div class="spacing-controls" data-spacing="' + group + '">' + ANNOTATION_PROPERTY_FIELDS.filter(field => field.group === group).map(field => '<label><small data-field="' + field.key.slice(group.length + 1) + '"></small>' + control(field) + '</label>').join('') + '</div></div>'
  return html
}
// 独立视图的安全兜底配色；实际主题和按钮颜色从可信应用页面同步。
const SURFACE_CSS = `
:root{color-scheme:light;--primary:#262626;--primary-foreground:#fafafa;--primary-hover:#464646;--popover:#fff;--popover-foreground:#252525;--muted:#f5f5f5;--muted-foreground:#737373;--border:#e5e5e5;--input:#d4d4d4;--ring:#8a8a8a;--border-floating:rgba(0,0,0,.05);--shadow-floating:0 4px 24px rgba(0,0,0,.08);--shadow-tooltip:0 2px 10px rgba(0,0,0,.06);--hover:rgba(0,0,0,.045);--active:rgba(0,0,0,.08);--scrollbar:#b8b8b8;--selection:#e8f1ff;--selection-foreground:#1d5fbf;--destructive:#b42318;--success:#237345}
@media(prefers-color-scheme:dark){
:root{color-scheme:dark;--primary:#e5e5e5;--primary-foreground:#262626;--primary-hover:#b9b9b9;--popover:#363636;--popover-foreground:#dfdfdf;--muted:#2d2d2d;--muted-foreground:#b8b8b8;--border:#484848;--input:#595959;--border-floating:rgba(255,255,255,.08);--shadow-floating:0 4px 24px rgba(0,0,0,.2);--shadow-tooltip:0 2px 10px rgba(0,0,0,.16);--hover:rgba(255,255,255,.1);--active:rgba(255,255,255,.16);--scrollbar:#707070;--selection:#414955;--selection-foreground:#aacdff;--destructive:#ffb4a9;--success:#b2e4c0}
}
*{box-sizing:border-box}
html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent}
body{padding:8px;font:13px -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;-webkit-font-smoothing:antialiased}
button,textarea{font:inherit}
button{display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;width:28px;height:28px;padding:0;border:0;border-radius:7px;background:transparent;color:inherit;cursor:pointer;transition:background-color .12s,color .12s,opacity .12s}
button:hover{background:var(--hover)}
button:focus-visible{outline:2px solid var(--ring);outline-offset:2px}
button:disabled{opacity:.42;cursor:default}
button svg{width:17px;height:17px;pointer-events:none}
.shell{width:100%;box-shadow:var(--shadow-floating)}
.marker-badge{width:26px;height:26px;border:2px solid white;border-radius:8px;background:#2f93ff;color:white;font:600 12px/22px sans-serif;text-align:center;box-shadow:0 1px 4px #0004;user-select:none}
.editor{margin:0;padding:7px 8px;border:1px solid var(--border-floating);border-radius:24px;background:var(--popover);color:var(--popover-foreground)}
.input-row{display:flex;align-items:center;gap:7px;min-height:30px}
#options{width:25px;color:var(--muted-foreground)}
#options:hover,#options[aria-expanded="true"]{color:var(--popover-foreground);background:var(--muted)}
textarea{display:block;flex:1;min-width:0;width:100%;min-height:30px;max-height:108px;resize:none;border:0;outline:none;background:transparent;color:var(--popover-foreground);padding:5px 0;font:13px/20px -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif}
textarea::placeholder{color:var(--muted-foreground)}
.save.primary{width:28px;height:28px;align-self:flex-end;border-radius:50%;background:var(--primary);color:var(--primary-foreground);margin-bottom:1px}
.save.primary:hover{background:var(--primary-hover)}
.save.primary:disabled{opacity:.42}
.save svg{width:16px;height:16px}
.editor.properties-open{padding:7px 0 0;overflow:hidden}
.properties-open .input-row{padding:0 10px 5px}
.properties-open #options{background:var(--muted);color:var(--popover-foreground);border-radius:50%}
#editor-menu{font-size:12px;line-height:18px}
.property-heading{height:28px;display:flex;align-items:center;justify-content:space-between;padding:0 14px;background:var(--muted)}
.property-heading code{font:11px ui-monospace,SFMono-Regular,Consolas,monospace;color:var(--muted-foreground)}
#editor-drag{width:22px;height:24px;color:var(--muted-foreground);cursor:grab;font-size:17px}
#editor-drag:active{cursor:grabbing}
#property-fields{max-height:220px;overflow-y:auto;overflow-x:hidden;padding:2px 14px 8px}
#property-fields::-webkit-scrollbar{width:5px}
#property-fields::-webkit-scrollbar-thumb{background:var(--scrollbar);border-radius:4px}
.property-row{display:flex;align-items:center;gap:8px;min-height:36px}
.property-section{border-top:1px solid var(--border);padding-top:7px;margin-top:5px}
.property-label{flex:1;min-width:0;overflow-wrap:anywhere}
.property-control{display:flex;align-items:center;min-width:0;width:156px;height:29px;border:1px solid var(--input);border-radius:10px;overflow:hidden}
.property-control input,.property-control select{width:100%;min-width:0;height:27px;border:0;outline:none;background:transparent;color:var(--popover-foreground);padding:0 10px;font:11px ui-monospace,SFMono-Regular,Consolas,monospace;text-overflow:ellipsis}
.property-control:focus-within{border-color:var(--ring)}
.property-control input:disabled{opacity:.4}
.property-control select{padding-inline-end:2px}
.property-control select option{background:var(--popover);color:var(--popover-foreground)}
.property-control input.color-swatch{width:23px;min-width:23px;height:21px;padding:0;margin-inline-start:6px;border-radius:7px;cursor:pointer}
.color-swatch::-webkit-color-swatch-wrapper{padding:0}
.color-swatch::-webkit-color-swatch{border:0;border-radius:6px}
.property-unit{padding-inline-end:11px;color:var(--muted-foreground);font:11px ui-monospace,SFMono-Regular,Consolas,monospace}
#aspect{width:20px;height:24px;margin-inline-end:auto;color:var(--muted-foreground)}
#aspect[aria-pressed="true"]{color:var(--selection-foreground);background:var(--selection)}
.spacing-label{width:88px;justify-content:flex-start;gap:5px;height:28px;font-size:12px;color:var(--popover-foreground)}
.spacing-label[aria-expanded="true"] span:last-child{transform:rotate(90deg)}
.spacing-controls{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));flex:1;min-width:0;border:1px solid var(--input);border-radius:10px;overflow:hidden}
.spacing-controls label{min-width:0;text-align:center}
.spacing-controls label+label{border-inline-start:1px solid var(--border)}
.spacing-controls small{display:none;font-size:9px;color:var(--muted-foreground)}
.spacing-controls.expanded small{display:block}
.spacing-controls .property-control{width:100%;border:0;border-radius:0}
.spacing-controls input{padding:0 3px;text-align:center}
.spacing-controls .property-unit{display:none}
.property-footer{height:42px;border-top:1px solid var(--border);display:flex;align-items:center;gap:8px;padding:6px 10px}
.property-footer .property-cancel{width:auto;height:26px;padding:0 9px;border:1px solid var(--input);border-radius:14px;color:var(--popover-foreground);font-size:12px}
.property-footer #delete{width:auto;height:25px;padding:0 5px;color:var(--destructive);font-size:11px}
.property-footer .save{margin-inline-start:auto}
#properties-unavailable{padding:12px 14px;margin:0;font-size:12px;color:var(--muted-foreground)}
@media(max-width:300px){.property-control{width:132px}.property-label{font-size:11px}.spacing-label{width:70px}.property-row{gap:5px}#property-fields{padding-left:10px;padding-right:10px}}
.toolbar{padding:6px 7px;border:1px solid var(--border-floating);border-radius:12px;background:var(--popover);color:var(--popover-foreground)}
nav{display:flex;align-items:center;gap:5px;min-height:30px}
.toolbar button:hover{background:var(--hover);color:var(--popover-foreground)}
.toolbar button:active{background:var(--active)}
.toolbar button:disabled{color:var(--muted-foreground)}
#drag{width:15px;color:var(--muted-foreground);cursor:grab}
#drag:active{cursor:grabbing}
#count{display:flex;align-items:center;gap:2px;min-width:0;white-space:nowrap;margin-inline-end:4px;color:var(--popover-foreground);font-size:12px;letter-spacing:.1px}
#count .caption{min-width:0;overflow:hidden;text-overflow:ellipsis}
#total{flex:none}
.actions{display:flex;align-items:center;gap:4px;margin-inline-start:auto}
.toolbar #send{width:auto;min-width:45px;padding:0 11px;border-radius:11px;background:var(--primary);color:var(--primary-foreground);font-size:12px;font-weight:500}
.toolbar #send:hover{background:var(--primary-hover)}
.toolbar #send:disabled{opacity:.42}
.toolbar [data-action="close"]{width:23px;color:var(--muted-foreground)}
.toolbar [data-action="close"] svg{width:14px;height:14px}
i{height:16px;border-inline-start:1px solid var(--input);margin:0 2px}
#confirm{align-items:center;justify-content:flex-end;gap:4px;flex:1;min-width:0;font-size:11px}
#confirm:not([hidden]){display:flex}
#confirm button{width:auto;padding:0 8px;font-size:11px}
#confirm button:first-of-type{color:var(--destructive)}
#error,#notice{margin:7px 6px 2px;color:var(--destructive);font-size:11px;line-height:17px;max-height:36px;overflow:auto;overflow-wrap:anywhere}
#notice{color:var(--success)}
#toolbar-tooltip{position:fixed;top:8px;left:8px;z-index:1;width:max-content;max-width:calc(100% - 16px);padding:6px 9px;border:1px solid var(--border);border-radius:7px;background:var(--popover);color:var(--popover-foreground);box-shadow:var(--shadow-tooltip);font-size:12px;line-height:18px;overflow-wrap:anywhere;pointer-events:none}
[hidden]{display:none!important}
@media(max-width:340px){nav{gap:2px}.toolbar{padding-left:5px;padding-right:5px}#count{font-size:11px;margin-inline-end:2px}.actions{gap:1px}.toolbar button{width:24px}#drag{width:12px}.toolbar #send{min-width:40px;padding:0 7px}i{margin:0}}
@media(max-width:300px){#count .caption{display:none}}
@media(max-width:240px){nav{flex-wrap:wrap}.actions{order:1;flex-basis:100%;justify-content:center}.toolbar [data-action="close"]{margin-inline-start:auto}}
@media(prefers-reduced-motion:reduce){button{transition:none}}
`
function surfaceRuntime(binding: string, kind: 'editor' | 'toolbar' | 'marker', fields: AnnotationPropertyField[], language: ReturnType<typeof surfaceLanguage>) {
  const global = globalThis as any
  let anchor = '', properties: AnnotationProperties | null = null, maxHeight = 420, ratio: number | null = null
  const emit = (value: AnnotationSurfaceAction) => global[binding](JSON.stringify({ ...value, text: value.text ?? input?.value, anchor }))
  const input = document.getElementById('text') as HTMLTextAreaElement | null
  const form = document.querySelector('form')
  let busy = false, editing = false, addOnly = false, height = 0
  let dragging: { x: number; y: number } | null = null, comparing = false
  const button = (action: string) => document.querySelector<HTMLButtonElement>('[data-action="'+action+'"]')
  const tooltip = document.getElementById('toolbar-tooltip')
  let tooltipButton: HTMLButtonElement | null = null, tooltipTimer: number | undefined, noticeTimer: number | undefined
  const resize = () => {
    if (input) { input.style.height = '30px'; input.style.height = Math.max(30,Math.min(108,input.scrollHeight)) + 'px' }
    const shell = document.querySelector<HTMLElement>('.shell')!
    const propertyFields = document.getElementById('property-fields')
    if (propertyFields && !document.getElementById('editor-menu')?.hidden) propertyFields.style.maxHeight = Math.max(0,Math.min(220,maxHeight-(document.querySelector<HTMLElement>('.input-row')?.offsetHeight ?? 40)-105)) + 'px'
    let tooltipHeight = 0
    if (tooltip) {
      if (!tooltip.hidden && tooltipButton) {
        tooltipHeight = tooltip.offsetHeight + 6
        const rect = tooltipButton.getBoundingClientRect()
        tooltip.style.left = Math.max(8, Math.min(innerWidth - tooltip.offsetWidth - 8, rect.x + rect.width / 2 - tooltip.offsetWidth / 2)) + 'px'
      }
      // 向上扩展原生视图并留出提示高度，工具条按钮的屏幕位置保持不变。
      document.body.style.paddingTop = 8 + tooltipHeight + 'px'
    }
    const next = Math.min(420, Math.ceil(shell.scrollHeight + 18 + tooltipHeight))
    if (height !== next) { height = next; emit({ type: 'resize', height: next }) }
  }
  const hideTooltip = () => {
    clearTimeout(tooltipTimer)
    tooltipButton?.removeAttribute('aria-describedby'); tooltipButton = null
    if (tooltip && !tooltip.hidden) { tooltip.hidden = true; resize() }
  }
  const showTooltip = (target: HTMLButtonElement) => {
    if (!tooltip || tooltipButton !== target) return
    tooltip.textContent = target.dataset.tooltip ?? ''
    tooltip.hidden = false; target.setAttribute('aria-describedby',tooltip.id); resize()
  }
  if (tooltip) {
    document.addEventListener('pointermove', event => {
      const target = (event.target as Element).closest<HTMLButtonElement>('button[data-tooltip]')
      if (target === tooltipButton) return
      hideTooltip()
      if (target && !dragging && !comparing) {
        tooltipButton = target; tooltipTimer = window.setTimeout(() => showTooltip(target),250)
      }
    })
    document.documentElement.addEventListener('pointerleave', hideTooltip)
    document.addEventListener('pointerdown', hideTooltip, true)
    document.addEventListener('focusin', event => {
      const target = (event.target as Element).closest<HTMLButtonElement>('button[data-tooltip]')
      if (target?.matches(':focus-visible')) { hideTooltip(); tooltipButton = target; showTooltip(target) }
    })
    document.addEventListener('focusout', hideTooltip)
  }
  const save = () => {
    if (!input || busy || !input.value.trim() && !properties?.changes.length || Array.from(input.value.trim()).length > 2000) return
    emit({ type: 'save', text: input.value.trim() })
  }
  form?.addEventListener('submit', event => { event.preventDefault(); save() })
  input?.addEventListener('input', () => {
    emit({ type: 'text', text: input.value })
    button('save')!.disabled = busy || !input.value.trim() && !properties?.changes.length || Array.from(input.value.trim()).length > 2000
    resize()
  })
  input?.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) { event.preventDefault(); save() }
  })
  document.addEventListener('click', event => {
    if (!event.isTrusted) return
    const action = (event.target as Element).closest<HTMLButtonElement>('[data-action]')?.dataset.action
    if (!action || busy) return
    if (action === 'options') {
      const menu = document.getElementById('editor-menu')!; menu.hidden = !menu.hidden
      form!.classList.toggle('properties-open',!menu.hidden); button('options')!.setAttribute('aria-expanded',String(!menu.hidden))
      ;(menu.hidden ? document.querySelector('.input-row')! : document.querySelector('.property-footer')!).append(button('save')!)
      if (!menu.hidden) emit({ type: 'properties-open' })
      resize(); return
    }
    if (action === 'aspect') {
      const width = parseFloat(properties?.values.width ?? ''), height = parseFloat(properties?.values.height ?? '')
      ratio = ratio === null && width > 0 && height > 0 ? width/height : null
      button('aspect')!.setAttribute('aria-pressed',String(ratio !== null)); return
    }
    if (action.startsWith('spacing-')) {
      const control = document.querySelector<HTMLElement>('[data-spacing="'+action.slice(8)+'"]')!
      const expanded = control.classList.toggle('expanded'); button(action)!.setAttribute('aria-expanded',String(expanded)); resize(); return
    }
    if (action === 'save') save()
    else if (!['drag','editor-drag','compare'].includes(action)) emit({ type: action, addOnly })
  })
  const compare = document.querySelector<HTMLButtonElement>('[data-action="compare"]')
  compare?.addEventListener('pointerdown', event => {
    if (!event.isTrusted || busy) return
    event.preventDefault(); compare.setPointerCapture(event.pointerId); comparing = true; emit({ type: 'compare-start' })
  })
  const endCompare = () => { if (comparing) { comparing = false; emit({ type: 'compare-end' }) } }
  compare?.addEventListener('pointerup', endCompare); compare?.addEventListener('pointercancel', endCompare)
  const drag = document.getElementById(kind === 'editor' ? 'editor-drag' : 'drag')
  drag?.addEventListener('pointerdown', event => {
    if (!event.isTrusted || busy) return
    event.preventDefault(); dragging = { x: event.screenX, y: event.screenY }; drag.setPointerCapture(event.pointerId)
  })
  drag?.addEventListener('pointermove', event => {
    if (!dragging) return
    const dx = event.screenX-dragging.x, dy = event.screenY-dragging.y
    dragging = { x: event.screenX, y: event.screenY }; emit({ type: 'move', dx, dy })
  })
  drag?.addEventListener('pointerup', () => { dragging = null }); drag?.addEventListener('pointercancel', () => { dragging = null })
  drag?.addEventListener('keydown', event => {
    const step = event.shiftKey ? 1 : 8
    const arrows: Record<string, [number, number]> = { ArrowLeft: [-step,0], ArrowRight: [step,0], ArrowUp: [0,-step], ArrowDown: [0,step] }
    if (arrows[event.key]) { event.preventDefault(); emit({ type: 'move', dx: arrows[event.key][0], dy: arrows[event.key][1] }) }
    else if (event.key === 'Home') { event.preventDefault(); emit({ type: 'home' }) }
  })
  document.addEventListener('keydown', event => {
    addOnly = event.metaKey || event.ctrlKey
    if (event.key === 'Escape' && !event.isComposing && tooltip && !tooltip.hidden) { event.preventDefault(); hideTooltip(); return }
    if (event.key === 'Escape' && !event.isComposing && !busy) { event.preventDefault(); emit({ type: kind === 'editor' ? 'cancel' : 'close' }) }
    if (event.target === compare && (event.key === ' ' || event.key === 'Enter') && !busy) { event.preventDefault(); if (!comparing) { comparing = true; emit({ type: 'compare-start' }) } }
  })
  document.addEventListener('keyup', event => { addOnly = event.metaKey || event.ctrlKey; if (event.target === compare) endCompare() })
  addEventListener('blur', () => { addOnly = false; endCompare(); dragging = null; hideTooltip() })
  // 属性输入不能等到失焦才提交，否则仍在打字时保存按钮会保持禁用。
  document.getElementById('property-fields')?.addEventListener('input', event => {
    if (!event.isTrusted || busy) return
    const control = event.target as HTMLInputElement | HTMLSelectElement
    const key = control.dataset.property ?? control.dataset.color
    if (!key) return
    const values: Record<string,string> = { [key]: control.value }
    if (ratio !== null && (key === 'width' || key === 'height') && Number.isFinite(Number(control.value))) values[key === 'width' ? 'height' : 'width'] = String(Math.round(Number(control.value)*(key === 'width' ? 1/ratio : ratio)*1000)/1000)
    emit({ type: 'properties-change', values })
  })
  document.getElementById('property-fields')?.addEventListener('keydown', event => {
    if (event instanceof KeyboardEvent && event.key === 'Enter' && !event.isComposing && event.keyCode !== 229 && event.target instanceof HTMLInputElement && event.target.type !== 'color') { event.preventDefault(); event.target.blur() }
  })
  const renderProperties = () => {
    document.getElementById('element-tag')!.textContent = properties ? '<'+properties.tag+'>' : language.copy.region
    document.getElementById('property-fields')!.hidden = !properties
    document.getElementById('properties-unavailable')!.hidden = Boolean(properties)
    if (!properties) return
    for (const field of fields) {
      const control = document.querySelector<HTMLInputElement | HTMLSelectElement>('[data-property="'+field.key+'"]')!
      const raw = properties.values[field.key] ?? ''
      if (control instanceof HTMLSelectElement) {
        const options = field.kind === 'font' ? [raw,'Arial','Arial Narrow','system-ui','sans-serif','serif','monospace'] : [raw,'100','200','300','400','500','600','700','800','900']
        control.replaceChildren(...[...new Set(options)].map(value => { const option = document.createElement('option'); option.value = value; option.textContent = value; return option }))
      }
      const pixels = field.unit && /^-?[\d.]+px$/.test(raw)
      if (document.activeElement !== control) control.value = pixels ? raw.slice(0,-2) : raw
      const unit = document.querySelector<HTMLElement>('[data-unit="'+field.key+'"]'); if (unit) unit.textContent = pixels ? 'px' : ''
      control.disabled = busy || field.key === 'text' && !properties.textEditable
      if (field.key === 'text') control.title = properties.textEditable ? '' : language.copy.plainText
      const swatch = document.querySelector<HTMLInputElement>('[data-color="'+field.key+'"]')
      if (swatch) {
        const channels = raw.match(/[\d.]+/g)
        if (channels && channels.length >= 3) swatch.value = '#'+channels.slice(0,3).map(value => Math.max(0,Math.min(255,Math.round(Number(value)))).toString(16).padStart(2,'0')).join('')
        swatch.style.backgroundColor = raw
      }
    }
  }
  let markerNumber: number | undefined, total: number | undefined
  let currentError: AnnotationFeedback = '', currentNotice: AnnotationFeedback = ''
  const feedback = (value: AnnotationFeedback) => {
    if (typeof value === 'string') return value
    const message = language.copy[value.key]
    if (value.field) return message.replace('{{field}}', language.labels[value.field] ?? value.field)
    return value.limit === undefined ? message : message.replace('{{limit}}', value.limit.toLocaleString(language.locale))
  }
  const applyLanguage = (next: typeof language) => {
    language = next
    const { copy, labels, locale, direction } = language
    document.documentElement.lang = locale
    document.documentElement.dir = direction
    document.title = copy[kind]
    for (const node of document.querySelectorAll<HTMLElement>('[data-copy]')) node.textContent = copy[node.dataset.copy as AnnotationMessage]
    for (const node of document.querySelectorAll<HTMLElement>('[data-label]')) node.setAttribute('aria-label', copy[node.dataset.label as AnnotationMessage])
    for (const node of document.querySelectorAll<HTMLElement>('[data-hint]')) {
      const hint = copy[node.dataset.hint as AnnotationMessage]
      if (tooltip) node.dataset.tooltip = hint
      else node.title = hint
    }
    if (input) {
      input.placeholder = copy.comment
      for (const node of document.querySelectorAll<HTMLElement>('[data-field]')) node.textContent = copy.fields[node.dataset.field as keyof typeof copy.fields]
      for (const node of document.querySelectorAll<HTMLElement>('[data-property]')) node.setAttribute('aria-label', labels[node.dataset.property!])
      for (const node of document.querySelectorAll<HTMLElement>('[data-color]')) node.setAttribute('aria-label', copy.colorPicker.replace('{{field}}', labels[node.dataset.color!]))
      const rawText = document.querySelector<HTMLElement>('[data-property="text"]')!
      rawText.title = properties && !properties.textEditable ? copy.plainText : ''
      document.getElementById('element-tag')!.textContent = properties ? '<' + properties.tag + '>' : anchor ? copy.region : copy.readElement
    }
    const visibility = button('visibility')
    if (visibility) {
      const hint = visibility.getAttribute('aria-pressed') === 'true' ? copy.showMarkers : copy.hideMarkers
      visibility.setAttribute('aria-label', hint)
      visibility.dataset.tooltip = hint
    }
    if (markerNumber !== undefined) document.getElementById('marker-number')!.setAttribute('aria-label', copy.markerNumber.replace('{{number}}', String(markerNumber)))
    if (total !== undefined) document.getElementById('total')!.textContent = total.toLocaleString(locale)
    const error = document.getElementById('error'), notice = document.getElementById('notice')
    if (error) error.textContent = feedback(currentError)
    if (notice) notice.textContent = feedback(currentNotice)
    if (tooltipButton && tooltip && !tooltip.hidden) showTooltip(tooltipButton)
    resize()
  }
  global.__annotationSurface = {
    language: applyLanguage,
    update(state: AnnotationSurfaceState) {
      hideTooltip()
      if (typeof state.busy === 'boolean') busy = state.busy
      if (typeof state.editing === 'boolean') editing = state.editing
      if (input && state.text !== undefined) {
        if (input.value !== state.text) input.value = state.text
        document.getElementById('editor-menu')!.hidden = true
        button('options')!.setAttribute('aria-expanded','false')
        form!.classList.remove('properties-open'); document.querySelector('.input-row')!.append(button('save')!)
      }
      if (state.anchor !== undefined && anchor !== state.anchor) { anchor = state.anchor; properties = null; ratio = null; button('aspect')?.setAttribute('aria-pressed','false') }
      if (state.maxHeight !== undefined) maxHeight = Math.min(420,state.maxHeight)
      if (state.properties !== undefined) properties = state.properties
      if (input && state.number !== undefined) input.setAttribute('data-number',String(state.number))
      const marker = document.getElementById('marker-number'); if (marker && state.number !== undefined) { markerNumber = state.number; marker.textContent = String(markerNumber); marker.setAttribute('aria-label', language.copy.markerNumber.replace('{{number}}', String(markerNumber))) }
      const count = document.getElementById('total'); if (count && state.count !== undefined) { total = state.count; count.textContent = total.toLocaleString(language.locale) }
      const error = document.getElementById('error')!; if (state.error !== undefined) { currentError = state.error; error.textContent = feedback(currentError); error.hidden = !state.error }
      const notice = document.getElementById('notice')
      if (notice && state.notice !== undefined) {
        clearTimeout(noticeTimer)
        currentNotice = state.notice; notice.textContent = feedback(currentNotice); notice.hidden = !state.notice
        if (state.notice) noticeTimer = window.setTimeout(() => { notice.hidden = true; resize() }, 2500)
      }
      for (const control of document.querySelectorAll<HTMLButtonElement | HTMLTextAreaElement | HTMLInputElement | HTMLSelectElement>('button,textarea,input,select')) control.disabled = busy
      if (input) renderProperties()
      if (input) { button('save')!.disabled = busy || !input.value.trim() && !properties?.changes.length || Array.from(input.value.trim()).length > 2000; button('delete')!.hidden = !editing }
      if (state.count !== undefined && button('send')) button('send')!.disabled = busy || !state.count
      if (state.hidden !== undefined) { const visibility = button('visibility')!; visibility.setAttribute('aria-pressed',String(state.hidden)); visibility.setAttribute('aria-label',state.hidden ? language.copy.showMarkers : language.copy.hideMarkers); visibility.dataset.tooltip = state.hidden ? language.copy.showMarkers : language.copy.hideMarkers }
      if (state.confirm !== undefined) { document.getElementById('confirm')!.hidden = !state.confirm; document.querySelector<HTMLElement>('.actions')!.hidden = state.confirm }
      resize()
    },
    focus() { input?.focus(); input?.setSelectionRange(input.value.length,input.value.length) }
  }
  addEventListener('resize', resize)
  applyLanguage(language)
}
