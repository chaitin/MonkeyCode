/**
 * [INPUT]: 读取桌面词表、原始 HTML 和执行设备字体，在独立 iframe 预览编辑。
 * [OUTPUT]: 提供元素样式、文字和图片编辑，保留内容冲突。
 * [POS]: 画布 HTML 编辑面板。切换语言沿用原选区与草稿。保存按原文核对版本，写入 CSS 原值。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { designCall, DESIGN_MEDIA_TIMEOUT_MS } from '@/services/design'
import { host, windowTarget } from '@/services/host'
import { notifyError } from '@/shared/notify-error'
import { SelectField } from '@/shared/ui/SelectField'
import { ColorField } from '@/shared/ui/ColorField'
import { POSTER_FONTS } from '@monkeyai/ui/assets/fonts/poster/catalog'

interface ElementDraft {
  key: string
  tag: string
  image: boolean
  imageKind?: 'element' | 'background'
  assetPath?: string
  html: string
  x: number
  y: number
  width: number
  height: number
  opacity: number
  color: string
  background: string
  fontFamily: string
  fontSize: number
  fontWeight: string
  lineHeight: string
  letterSpacing: number
  borderRadius: number
  borderColor: string
  borderWidth: number
  borderStyle: string
  padding: [number, number, number, number]
  margin: [number, number, number, number]
  display: string
  flexDirection: string
  justifyContent: string
  alignItems: string
  gap: number
  objectFit: string
  dirty: Record<string, boolean>
}

interface PanelPosition { left: number; top: number }
const EDITABLE = '[data-monkeyai-element]'
const PANEL_WIDTH = 380
const PANEL_GAP = 16
const PANEL_MARGIN = 16
const CJK_FONT_PREVIEW = '我爱 MonkeyAI 123'
const LATIN_FONT_PREVIEW = 'MonkeyAI 123'
const CHINESE_FONT_SAMPLE = '中文字体示例'
/** Wingdings/Webdings 把私用区映到与 ASCII 相同的字形，用它可以识别纯图标字体。 */
const ICON_FONT_PROBE = '\uF041'
const chineseFontSupport = new Map<string, boolean>()
const iconFonts = new Map<string, boolean>()
const renderedTextSignatures = new Map<string, number | undefined>()

type FontPreviewStyle = CSSProperties & { '--font-preview-family': string }
interface LocalFontData { family: string }
const BUILT_IN_FONT_FAMILIES = POSTER_FONTS.map(font => font.family)
const FONT_LABELS = new Map(POSTER_FONTS.map(font => [font.family, font.label]))
const FONT_SCRIPTS = new Map(POSTER_FONTS.map(font => [font.family, font.script]))
/** 内置字体按是否覆盖汉字分成两组；混合字体跟随中文字体，排在前面。 */
const CJK_FONT_FAMILIES = new Set(POSTER_FONTS.filter(font => font.script !== 'latin').map(font => font.family))

function quotedFontFamily(family: string): string {
  return `"${family.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
}

function fontPreviewStyle(family: string): FontPreviewStyle {
  return { '--font-preview-family': quotedFontFamily(family) }
}

function usableFontFamilies(fonts: string[]): string[] {
  return [...new Set(fonts.map(font => font.trim()).filter(font => font && !font.startsWith('.')))].sort((a, b) => a.localeCompare(b))
}

/**
 * Wingdings/Webdings 一类图标字体把图标挂在 A–Z 上，选进列表只会显示一串看不懂的符号。
 * 判定方式是私用区码位与字母 A 渲染结果完全一致：正常文字字体不会这样映射。
 * 判定结果按字族缓存；画布不可用时一律保留，不因检测失败丢掉可用字体。
 */
function isIconFont(family: string): boolean {
  const cached = iconFonts.get(family)
  if (cached !== undefined) return cached
  const quoted = quotedFontFamily(family)
  const letter = renderedTextSignature(`${quoted}, serif`, 'A')
  const privateUse = renderedTextSignature(`${quoted}, serif`, ICON_FONT_PROBE)
  const fallback = renderedTextSignature('serif', 'A')
  const icon = letter !== undefined && privateUse !== undefined && fallback !== undefined && letter !== fallback && letter === privateUse
  iconFonts.set(family, icon)
  return icon
}

function renderedTextSignature(fontFamily: string, text = CHINESE_FONT_SAMPLE): number | undefined {
  const key = `${fontFamily}\u0000${text}`
  if (renderedTextSignatures.has(key)) return renderedTextSignatures.get(key)
  try {
    const canvas = typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(320, 80)
      : typeof document !== 'undefined' ? Object.assign(document.createElement('canvas'), { width: 320, height: 80 }) : undefined
    if (!canvas) return undefined
    const context = canvas.getContext('2d')
    if (!context) return undefined
    context.clearRect(0, 0, canvas.width, canvas.height)
    context.font = `48px ${fontFamily}`
    context.fillText(text, 4, 56)
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data
    let signature = 2166136261
    for (let index = 3; index < pixels.length; index += 4) signature = Math.imul(signature ^ pixels[index]!, 16777619)
    const result = signature >>> 0
    renderedTextSignatures.set(key, result)
    return result
  } catch {
    return undefined
  }
}

function fontSupportsChinese(family: string): boolean {
  const script = FONT_SCRIPTS.get(family)
  if (script) return script !== 'latin'
  const cached = chineseFontSupport.get(family)
  if (cached !== undefined) return cached
  const quoted = quotedFontFamily(family)
  const monospace = renderedTextSignature('monospace')
  const serif = renderedTextSignature('serif')
  const withMonospace = renderedTextSignature(`${quoted}, monospace`)
  const withSerif = renderedTextSignature(`${quoted}, serif`)
  const supported = monospace === undefined || serif === undefined || withMonospace === undefined || withSerif === undefined
    ? true
    : withMonospace !== monospace && withSerif !== serif
  chineseFontSupport.set(family, supported)
  return supported
}

function fontPreviewText(family: string, language: string): string {
  if (!fontSupportsChinese(family)) return LATIN_FONT_PREVIEW
  if (language === 'zh-CN') return CJK_FONT_PREVIEW
  return language === 'zh-TW' ? '我愛 MonkeyAI 123' : '山水 Aa 123'
}

function fontFaceRules(rules: CSSRuleList, output: string[]): void {
  for (const rule of rules) {
    if (rule.cssText.trimStart().startsWith('@font-face')) output.push(rule.cssText)
    const nested = (rule as CSSRule & { cssRules?: CSSRuleList }).cssRules
    if (nested) fontFaceRules(nested, output)
  }
}

/** Makes app-bundled fonts available inside isolated canvas iframe documents. */
export function installBundledFonts(target: Document): void {
  if (target.head.querySelector('[data-monkeyai-bundled-fonts]')) return
  const rules: string[] = []
  for (const sheet of document.styleSheets) {
    try { fontFaceRules(sheet.cssRules, rules) } catch { /* Ignore cross-origin stylesheets. */ }
  }
  if (!rules.length) return
  const style = target.createElement('style')
  style.dataset.monkeyaiBundledFonts = 'true'
  style.textContent = rules.join('\n')
  target.head.append(style)
}

let localFontFamiliesRequest: Promise<string[]> | undefined

function localFontFamilies(): Promise<string[]> {
  if (localFontFamiliesRequest) return localFontFamiliesRequest
  localFontFamiliesRequest = (async () => {
    let families: string[]
    if (host.kind === 'electron') {
      try { families = usableFontFamilies(windowTarget()?.transport === 'relay' ? (await designCall<{ fonts: string[] }>('design_fonts', {})).fonts : await host.listFonts()) } catch { return [] }
    } else {
      const query = (navigator as Navigator & { queryLocalFonts?: () => Promise<LocalFontData[]> }).queryLocalFonts
      if (!query) return []
      try {
        const fonts = await query()
        families = usableFontFamilies(fonts.map(font => font.family))
      } catch {
        // queryLocalFonts requires a browser permission; the editor still works with bundled fonts if it is denied.
        return []
      }
    }
    return families.filter(family => !isIconFont(family))
  })()
  return localFontFamiliesRequest
}

function FontPicker({ value, onChange }: { value: string; onChange(value: string): void }) {
  const { t, i18n } = useTranslation()
  const [fonts, setFonts] = useState<string[]>(BUILT_IN_FONT_FAMILIES)
  const [open, setOpen] = useState(false)
  const [loadingFonts, setLoadingFonts] = useState(false)
  const loading = useRef(false)
  const loadedSystemFonts = useRef(false)
  const picker = useRef<HTMLDivElement>(null)
  const current = value.split(',')[0]?.trim().replaceAll('"', '').replaceAll("'", '') || value
  const options = fonts.includes(current) || !current ? fonts : [current, ...fonts]
  const builtInOptions = options.filter(font => BUILT_IN_FONT_FAMILIES.includes(font))
  const localOptions = options.filter(font => !BUILT_IN_FONT_FAMILIES.includes(font))
  const cjkOptions = builtInOptions.filter(font => CJK_FONT_FAMILIES.has(font))
  const latinOptions = builtInOptions.filter(font => !CJK_FONT_FAMILIES.has(font))
  const renderOption = (font: string) => <button key={font} type="button" role="option" aria-selected={font === current} className="html-element-editor-font-option" onClick={() => { onChange(font); setOpen(false) }}>
    <span style={fontPreviewStyle(font)} dir="auto">{fontPreviewText(font, i18n.language)}</span><span dir="auto">{i18n.language.startsWith('zh') ? FONT_LABELS.get(font) ?? font : font}</span>
  </button>

  const loadFonts = async () => {
    if (loading.current || loadedSystemFonts.current) return
    loading.current = true
    setLoadingFonts(true)
    try {
      const local = await localFontFamilies()
      setFonts(current => [...new Set([...current, ...local])])
      loadedSystemFonts.current = true
    } finally {
      loading.current = false
      setLoadingFonts(false)
    }
  }

  useEffect(() => {
    if (!open) return
    const close = (event: MouseEvent) => { if (!picker.current?.contains(event.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open])

  return <div ref={picker} className="html-element-editor-font-picker">
    <button type="button" className="html-element-editor-font-trigger" aria-haspopup="listbox" aria-expanded={open} onClick={() => { const nextOpen = !open; setOpen(nextOpen); if (nextOpen) void loadFonts() }}>
      <span style={fontPreviewStyle(current)} dir="auto">{fontPreviewText(current, i18n.language)}</span><strong dir="auto">{current || t('htmlEditor.chooseFont')}</strong><span aria-hidden="true">⌄</span>
    </button>
    {open && <div className="html-element-editor-font-options" role="listbox" aria-label={t('subtitleEditor.font')}>
      {cjkOptions.length > 0 && <small className="html-element-editor-font-group">{t('htmlEditor.bundledChinese')}</small>}
      {cjkOptions.map(renderOption)}
      {latinOptions.length > 0 && <small className="html-element-editor-font-group">{t('htmlEditor.bundledLatin')}</small>}
      {latinOptions.map(renderOption)}
      {loadingFonts
        ? <small className="html-element-editor-font-group">{t('htmlEditor.loadingFonts')}</small>
        : localOptions.length > 0 && <><small className="html-element-editor-font-group">{t(host.kind === 'electron' && windowTarget()?.transport === 'relay' ? 'htmlEditor.remoteFonts' : 'htmlEditor.localFonts')}</small>{localOptions.map(renderOption)}</>}
    </div>}
  </div>
}

function indexEditableElements(document: Document): void {
  const elements = [...document.body.querySelectorAll<HTMLElement>('*')].filter(element => !['SCRIPT', 'STYLE', 'LINK', 'META'].includes(element.tagName))
  elements.forEach((element, index) => element.dataset.monkeyaiElement = String(index))
}

function parseEditable(content: string): Document {
  const document = new DOMParser().parseFromString(content, 'text/html')
  indexEditableElements(document)
  return document
}

function documentHtml(document: Document): string {
  return '<!doctype html>\n' + document.documentElement.outerHTML
}

function serialize(document: Document): string {
  document.querySelectorAll('[data-monkeyai-element]').forEach(element => element.removeAttribute('data-monkeyai-element'))
  document.querySelectorAll('[data-monkeyai-selected]').forEach(element => element.removeAttribute('data-monkeyai-selected'))
  document.querySelectorAll('[data-monkeyai-editor-style]').forEach(element => element.remove())
  return documentHtml(document)
}

function number(value: string, fallback = 0): number {
  const parsed = Number.parseFloat(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function imageReferences(content: string): string[] {
  const attributes = [...content.matchAll(/\b(?:src|poster)\s*=\s*(["'])(.*?)\1/gi)].map(match => match[2]!)
  const css = [...content.matchAll(/url\(\s*(["']?)(.*?)\1\s*\)/gi)].map(match => match[2]!)
  return [...attributes, ...css]
}

function backgroundUrl(value: string): string | undefined {
  return /^url\(["']?(.*?)["']?\)$/.exec(value.trim())?.[1]
}

function toHex(value: string, fallback: string): string {
  if (/^#[\da-f]{6}$/i.test(value)) return value
  const values = value.match(/[\d.]+/g)?.slice(0, 3).map(Number)
  return values?.length === 3 ? `#${values.map(part => Math.max(0, Math.min(255, Math.round(part))).toString(16).padStart(2, '0')).join('')}` : fallback
}

function spacing(style: CSSStyleDeclaration, prefix: 'padding' | 'margin'): [number, number, number, number] {
  return [number(style[`${prefix}Top`]), number(style[`${prefix}Right`]), number(style[`${prefix}Bottom`]), number(style[`${prefix}Left`])]
}

function applyFontFamily(element: HTMLElement, family: string): void {
  const value = quotedFontFamily(family)
  element.style.setProperty('font-family', value, 'important')
  element.querySelectorAll<HTMLElement>('*').forEach(child => {
    if (child.textContent?.trim()) child.style.setProperty('font-family', value, 'important')
  })
}

function applyDraft(element: HTMLElement, draft: ElementDraft): void {
  const style = element.style
  if (draft.dirty.x || draft.dirty.y) { style.position = 'absolute'; style.left = `${draft.x}px`; style.top = `${draft.y}px` }
  if (draft.dirty.width) style.width = `${Math.max(1, draft.width)}px`
  if (draft.dirty.height) style.height = `${Math.max(1, draft.height)}px`
  if (draft.dirty.opacity) style.opacity = String(Math.min(1, Math.max(0, draft.opacity)))
  if (draft.dirty.html && !draft.image && element.innerHTML !== draft.html) element.innerHTML = draft.html
  if (draft.dirty.fontFamily) applyFontFamily(element, draft.fontFamily)
  for (const [key, property, value] of [
    ['color', 'color', draft.color], ['background', 'backgroundColor', draft.background],
    ['fontSize', 'fontSize', `${Math.max(1, draft.fontSize)}px`], ['fontWeight', 'fontWeight', draft.fontWeight], ['lineHeight', 'lineHeight', draft.lineHeight],
    ['letterSpacing', 'letterSpacing', `${draft.letterSpacing}px`], ['borderRadius', 'borderRadius', `${Math.max(0, draft.borderRadius)}px`],
    ['borderColor', 'borderColor', draft.borderColor], ['borderWidth', 'borderWidth', `${Math.max(0, draft.borderWidth)}px`], ['borderStyle', 'borderStyle', draft.borderStyle],
    ['display', 'display', draft.display], ['flexDirection', 'flexDirection', draft.flexDirection], ['justifyContent', 'justifyContent', draft.justifyContent],
    ['alignItems', 'alignItems', draft.alignItems], ['gap', 'gap', `${Math.max(0, draft.gap)}px`],
  ] as const) if (draft.dirty[key]) style[property] = value
  if (draft.dirty.padding) style.padding = draft.padding.map(value => `${value}px`).join(' ')
  if (draft.dirty.margin) style.margin = draft.margin.map(value => `${value}px`).join(' ')
  if (draft.dirty.objectFit && draft.imageKind === 'element') style.objectFit = draft.objectFit
  if (draft.dirty.objectFit && draft.imageKind === 'background') style.backgroundSize = draft.objectFit === 'fill' ? '100% 100%' : draft.objectFit
}

export function HtmlElementEditor({ sessionId, nodeId, content, rawContent, frameStyle, forwardCanvasWheel = false, disabled = false, onDone }: { sessionId: string; nodeId: string; content: string; rawContent: string; frameStyle?: CSSProperties; forwardCanvasWheel?: boolean; disabled?: boolean; onDone(): void }) {
  const { t, i18n } = useTranslation()
  const h = (key: string) => t('htmlEditor.' + key)
  const frame = useRef<HTMLIFrameElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const selectedElement = useRef<HTMLElement | undefined>(undefined)
  const previewBase = useRef<HTMLElement | undefined>(undefined)
  const [sourceContent, setSourceContent] = useState(rawContent)
  const draftBase = useRef(rawContent)
  const disabledRef = useRef(disabled)
  disabledRef.current = disabled
  const [draft, setDraft] = useState<ElementDraft>()
  const [position, setPosition] = useState<PanelPosition>()
  // Dragging is remembered while the editor stays open, so blocking panels do not snap back per layer.
  const draggedPosition = useRef<PanelPosition | undefined>(undefined)
  const dragOffset = useRef<{ pointerId: number; x: number; y: number } | undefined>(undefined)
  const [saving, setSaving] = useState(false)
  const [processing, setProcessing] = useState<string>()
  const editableContent = useMemo(() => documentHtml(parseEditable(content)), [content])
  useEffect(() => setSourceContent(rawContent), [rawContent])
  useEffect(() => {
    const iframe = frame.current
    if (!forwardCanvasWheel || !iframe) return
    let installed: Document | null = null
    const forward = (event: WheelEvent) => {
      if ((event.target as HTMLElement).closest('input, textarea, select, [contenteditable="true"]')) return
      event.preventDefault()
      event.stopPropagation()
      const rect = iframe.getBoundingClientRect()
      // iframe events do not bubble into the canvas; zoom anchors need outer viewport coordinates.
      iframe.dispatchEvent(new window.WheelEvent('wheel', {
        bubbles: true, cancelable: true,
        clientX: rect.left + event.clientX * rect.width / Math.max(iframe.clientWidth, 1),
        clientY: rect.top + event.clientY * rect.height / Math.max(iframe.clientHeight, 1),
        deltaX: event.deltaX, deltaY: event.deltaY, deltaZ: event.deltaZ, deltaMode: event.deltaMode,
        ctrlKey: event.ctrlKey, metaKey: event.metaKey, shiftKey: event.shiftKey, altKey: event.altKey,
      }))
    }
    const attach = () => {
      installed?.removeEventListener('wheel', forward)
      installed = iframe.contentDocument
      installed?.addEventListener('wheel', forward, { passive: false })
    }
    attach()
    iframe.addEventListener('load', attach)
    return () => {
      installed?.removeEventListener('wheel', forward)
      iframe.removeEventListener('load', attach)
    }
  }, [forwardCanvasWheel])
  useLayoutEffect(() => {
    const element = panel.current
    if (!element || !position) return
    try { element.showPopover?.() } catch { /* Already in the top layer. */ }
    const bounds = element.getBoundingClientRect()
    const nextLeft = Math.max(PANEL_MARGIN, Math.min(position.left, window.innerWidth - bounds.width - PANEL_MARGIN))
    const maxTop = Math.max(PANEL_MARGIN, window.innerHeight - bounds.height - PANEL_MARGIN)
    const nextTop = Math.min(Math.max(position.top, PANEL_MARGIN), maxTop)
    if (nextLeft !== position.left || nextTop !== position.top) {
      if (draggedPosition.current) draggedPosition.current = { left: nextLeft, top: nextTop }
      setPosition({ left: nextLeft, top: nextTop })
    }
  }, [position, draft, i18n.language])

  const conflict = Boolean(draft && draftBase.current !== sourceContent)

  useLayoutEffect(() => {
    const element = selectedElement.current
    if (draft && !conflict && element?.isConnected) applyDraft(element, draft)
  }, [draft, conflict])

  const restorePreview = () => {
    const element = selectedElement.current
    const base = previewBase.current
    if (!element || !base) return
    const style = base.getAttribute('style')
    if (style === null) element.removeAttribute('style')
    else element.setAttribute('style', style)
    if (element.innerHTML !== base.innerHTML) element.innerHTML = base.innerHTML
  }

  const startDrag = (event: ReactPointerEvent<HTMLElement>) => {
    if (saving || event.button !== 0 || (event.target as HTMLElement).closest('button')) return
    const bounds = panel.current?.getBoundingClientRect()
    if (!bounds) return
    dragOffset.current = { pointerId: event.pointerId, x: event.clientX - bounds.left, y: event.clientY - bounds.top }
    event.currentTarget.setPointerCapture?.(event.pointerId)
    event.preventDefault()
  }

  const moveDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const offset = dragOffset.current
    const bounds = panel.current?.getBoundingClientRect()
    if (!offset || offset.pointerId !== event.pointerId || !bounds) return
    const next = {
      left: Math.max(PANEL_MARGIN, Math.min(event.clientX - offset.x, window.innerWidth - bounds.width - PANEL_MARGIN)),
      top: Math.max(PANEL_MARGIN, Math.min(event.clientY - offset.y, window.innerHeight - bounds.height - PANEL_MARGIN)),
    }
    draggedPosition.current = next
    setPosition(next)
  }

  const endDrag = (event: ReactPointerEvent<HTMLElement>) => {
    if (dragOffset.current?.pointerId !== event.pointerId) return
    dragOffset.current = undefined
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }

  const placeAtClick = (event: MouseEvent) => {
    const iframe = frame.current
    if (!iframe) return
    const bounds = iframe.getBoundingClientRect()
    const scaleX = bounds.width / Math.max(iframe.clientWidth, 1)
    const scaleY = bounds.height / Math.max(iframe.clientHeight, 1)
    const anchorX = bounds.left + event.clientX * scaleX
    const anchorY = bounds.top + event.clientY * scaleY
    const availableRight = window.innerWidth - anchorX - PANEL_GAP - PANEL_MARGIN
    const left = availableRight >= PANEL_WIDTH ? anchorX + PANEL_GAP : anchorX - PANEL_WIDTH - PANEL_GAP
    setPosition({
      left: Math.max(PANEL_MARGIN, Math.min(left, window.innerWidth - PANEL_WIDTH - PANEL_MARGIN)),
      top: Math.max(PANEL_MARGIN, anchorY + PANEL_GAP),
    })
  }

  const selectElement = (element: HTMLElement, event: MouseEvent) => {
    if (disabledRef.current || saving) return
    if (element === selectedElement.current && !conflict) {
      if (draggedPosition.current) setPosition(draggedPosition.current)
      else placeAtClick(event)
      return
    }
    const document = element.ownerDocument
    const key = element.dataset.monkeyaiElement!
    restorePreview()
    // Restoring an ancestor's HTML replaces descendants, including the original click target.
    element = document.querySelector<HTMLElement>(`[data-monkeyai-element="${key}"]`) ?? element
    draftBase.current = sourceContent
    document.querySelectorAll('[data-monkeyai-selected]').forEach(current => current.removeAttribute('data-monkeyai-selected'))
    previewBase.current = element.cloneNode(true) as HTMLElement
    element.dataset.monkeyaiSelected = 'true'
    selectedElement.current = element
    if (draggedPosition.current) setPosition(draggedPosition.current)
    else placeAtClick(event)
    const style = document.defaultView!.getComputedStyle(element)
    const rect = element.getBoundingClientRect()
    const rawElement = parseEditable(sourceContent).querySelector<HTMLElement>(`[data-monkeyai-element="${key}"]`)
    const imageKind = element.tagName === 'IMG' ? 'element' : style.backgroundImage && style.backgroundImage !== 'none' ? 'background' : undefined
    const backgroundIndex = imageKind === 'background' ? imageReferences(content).indexOf(backgroundUrl(style.backgroundImage) ?? '') : -1
    const assetPath = imageKind === 'element' ? rawElement?.getAttribute('src') ?? undefined : backgroundIndex >= 0 ? imageReferences(sourceContent)[backgroundIndex] : undefined
    setDraft({
      key, tag: element.tagName.toLowerCase(), image: Boolean(imageKind), imageKind, assetPath, html: imageKind ? '' : element.innerHTML,
      x: Math.round(element.offsetLeft), y: Math.round(element.offsetTop), width: Math.round(rect.width), height: Math.round(rect.height), opacity: number(style.opacity, 1),
      color: toHex(style.color, '#111111'), background: toHex(style.backgroundColor, '#ffffff'), fontFamily: style.fontFamily.replaceAll('"', ''),
      fontSize: number(style.fontSize, 16), fontWeight: style.fontWeight, lineHeight: style.lineHeight, letterSpacing: number(style.letterSpacing),
      borderRadius: number(style.borderRadius), borderColor: toHex(style.borderColor, '#000000'), borderWidth: number(style.borderWidth), borderStyle: style.borderStyle,
      padding: spacing(style, 'padding'), margin: spacing(style, 'margin'), display: style.display, flexDirection: style.flexDirection,
      justifyContent: style.justifyContent, alignItems: style.alignItems, gap: number(style.gap),
      objectFit: imageKind === 'background' ? style.backgroundSize === 'contain' ? 'contain' : style.backgroundSize === 'cover' ? 'cover' : 'fill' : style.objectFit || 'fill', dirty: {},
    })
  }

  const selectRef = useRef(selectElement)
  selectRef.current = selectElement

  const install = () => {
    const document = frame.current?.contentDocument
    if (!document) return
    installBundledFonts(document)
    const style = document.createElement('style')
    style.dataset.monkeyaiEditorStyle = 'true'
    style.textContent = `${EDITABLE}{cursor:pointer!important}${EDITABLE}:hover{outline:1px dashed #b86e46!important;outline-offset:-1px}[data-monkeyai-selected]{outline:2px solid #ff7a16!important;outline-offset:-2px}`
    document.head.append(style)
    // Pass-through poster layers may disable pointer hits in their source CSS. Editing uses
    // a separate live document, so restoring hit testing here does not alter saved HTML.
    for (const element of [document.documentElement, document.body, ...document.querySelectorAll<HTMLElement>(EDITABLE)]) {
      element.style.setProperty('pointer-events', 'auto', 'important')
    }
    document.addEventListener('click', event => {
      event.preventDefault(); event.stopPropagation()
      const target = (event.target as HTMLElement | null)?.closest<HTMLElement>(EDITABLE)
      if (target) selectRef.current(target, event as MouseEvent)
    }, true)
    document.addEventListener('keydown', event => { if (event.key === 'Escape') onDone() })
  }

  const persist = async (document: Document): Promise<string> => {
    const next = serialize(document)
    await designCall('canvas_update_html', { sessionId, nodeId, content: next, expectedContent: sourceContent })
    draftBase.current = next
    setSourceContent(next)
    return next
  }

  const apply = async () => {
    if (!draft || saving || disabled || conflict) return
    setSaving(true)
    try {
      const source = parseEditable(sourceContent)
      const element = source.querySelector<HTMLElement>(`[data-monkeyai-element="${draft.key}"]`)
      if (!element) throw new Error(h('missing'))
      applyDraft(element, draft)
      await persist(source)
      const live = selectedElement.current
      if (live) {
        indexEditableElements(live.ownerDocument)
        previewBase.current = live.cloneNode(true) as HTMLElement
      }
      setDraft(current => current ? { ...current, key: live?.dataset.monkeyaiElement ?? current.key, dirty: {} } : current)
    } catch (error) { notifyError(error, i18n.t('htmlEditor.saveFailed')) }
    finally { setSaving(false) }
  }

  const remove = async () => {
    if (!draft || saving || disabled || conflict) return
    setSaving(true)
    try {
      const source = parseEditable(sourceContent)
      const element = source.querySelector(`[data-monkeyai-element="${draft.key}"]`)
      if (!element) throw new Error(h('missing'))
      element.remove()
      await persist(source)
      const document = selectedElement.current?.ownerDocument
      selectedElement.current?.remove(); selectedElement.current = undefined; previewBase.current = undefined; draggedPosition.current = undefined; setDraft(undefined); setPosition(undefined)
      if (document) indexEditableElements(document)
    } catch (error) { notifyError(error, i18n.t('htmlEditor.deleteFailed')) }
    finally { setSaving(false) }
  }

  const processImage = async (action: 'remove_background' | 'upscale' | 'repair') => {
    if (!draft?.assetPath || processing || saving || disabled || conflict) return
    setProcessing(action)
    try {
      await designCall('canvas_html_image_media', { sessionId, nodeId, assetPath: draft.assetPath, action }, { timeout: DESIGN_MEDIA_TIMEOUT_MS })
    } catch (error) { notifyError(error, i18n.t('htmlEditor.imageFailed')) }
    finally { setProcessing(undefined) }
  }

  const patch = <K extends keyof ElementDraft>(key: K, value: ElementDraft[K]) => {
    if (saving) return
    setDraft(current => current ? { ...current, [key]: value, dirty: { ...current.dirty, [key]: true } } : current)
  }
  const numeric = (label: string, key: 'x' | 'y' | 'width' | 'height' | 'opacity' | 'fontSize' | 'letterSpacing' | 'borderRadius' | 'borderWidth' | 'gap', step?: number) => draft && (
    <label><span>{label}</span><input type="number" dir="ltr" value={draft[key]} step={step} onChange={event => patch(key, number(event.target.value, draft[key]))} /></label>
  )
  const spacingFields = (key: 'padding' | 'margin') => draft && <fieldset>
    <legend>{h(key)}</legend>
    <div className="html-element-editor-grid">{['top', 'right', 'bottom', 'left'].map((side, index) => <label key={side}>
      <span>{h(side)}</span><input type="number" dir="ltr" value={draft[key][index]} onChange={event => {
        const next = [...draft[key]] as [number, number, number, number]
        next[index] = number(event.target.value)
        patch(key, next)
      }} />
    </label>)}</div>
  </fieldset>
  const select = (key: 'objectFit' | 'borderStyle' | 'display' | 'flexDirection' | 'justifyContent' | 'alignItems', label: string, options: [string, string][], accessibleLabel = label) => draft && (
    <label><span>{label}</span><SelectField portalContainer={panel} label={accessibleLabel} value={draft[key]}
      options={options.map(([value, label]) => ({ value, label }))} onChange={value => patch(key, value)} /></label>
  )
  const color = (key: 'color' | 'background' | 'borderColor', label: string, accessibleLabel = label) => draft && (
    <div className="color-field-row"><span>{label}</span><ColorField compact portalContainer={panel} label={accessibleLabel}
      value={draft[key]} disabled={disabled || conflict || saving} onChange={value => patch(key, value)} /></div>
  )
  const cancelSelection = () => {
    if (saving) return
    restorePreview()
    selectedElement.current?.removeAttribute('data-monkeyai-selected'); selectedElement.current = undefined; previewBase.current = undefined; draggedPosition.current = undefined; setDraft(undefined); setPosition(undefined)
  }
  const localAsset = Boolean(draft?.assetPath && !/^(?:[a-z]+:|\/|#)/i.test(draft.assetPath) && !draft.assetPath.split(/[\\/]/).includes('..'))
  const imageToolsDisabled = disabled || conflict || saving || !localAsset || Boolean(processing)
  const elementLabel = draft?.imageKind === 'background' ? h('backgroundImage') : draft?.image ? t('canvasResults.image')
    : /^h[1-6]$/.test(draft?.tag ?? '') ? h('heading') : draft?.tag === 'p' || draft?.tag === 'span' ? h('body') : h('element')

  return <>
    <iframe ref={frame} title={h('iframe')} sandbox="allow-same-origin" srcDoc={editableContent} style={frameStyle} onLoad={install} />
    {draft && position && createPortal(<div ref={panel} className="html-element-editor" popover="manual" role="dialog"
      aria-label={t('htmlEditor.properties', { element: elementLabel })} style={{ left: position.left, top: position.top }} onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
      <header title={h('drag')} onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={endDrag}>
        <div><strong>{elementLabel}</strong><small>{h(draft.image ? 'imageHint' : 'textHint')}</small></div>
        <button type="button" aria-label={h('close')} disabled={saving} onClick={cancelSelection}>×</button>
      </header>
      {conflict && <p role="alert">{h('conflict')}</p>}
      <div className="html-element-editor-scroll" inert={saving}>
        {!draft.image && <fieldset><legend>{t('files.content')}</legend><textarea aria-label={t('files.content')} dir="ltr" value={draft.html} onChange={event => patch('html', event.target.value)} /></fieldset>}
        <fieldset><legend>{h('basic')}</legend><div className="html-element-editor-grid">
          {numeric('X', 'x')}{numeric('Y', 'y')}{numeric(h('width'), 'width')}{numeric(h('height'), 'height')}
          {numeric(t('mediaInspector.opacity'), 'opacity', 0.1)}{numeric(t('mediaInspector.radius'), 'borderRadius')}
        </div></fieldset>
        {draft.image ? <fieldset><legend>{t('canvasResults.image')}</legend>
          {select('objectFit', h('fit'), [['cover', h('cover')], ['contain', h('contain')], ['fill', h('fill')]])}
          <div className="html-element-editor-image-tools">
            <button type="button" disabled={imageToolsDisabled} onClick={() => void processImage('remove_background')}>{h('removeBackground')}</button>
            <button type="button" disabled={imageToolsDisabled} onClick={() => void processImage('repair')}>{h('repair')}</button>
            <button type="button" disabled={imageToolsDisabled} onClick={() => void processImage('upscale')}>{h('upscale')}</button>
          </div>{!localAsset && <small>{h('localOnly')}</small>}
        </fieldset> : <fieldset><legend>{t('canvasItem.textLayer')}</legend>
          <label className="html-element-editor-font-row"><span>{t('subtitleEditor.font')}</span><FontPicker value={draft.fontFamily} onChange={value => patch('fontFamily', value)} /></label>
          <div className="html-element-editor-grid">
            {numeric(t('subtitleEditor.size'), 'fontSize')}
            <label><span>{t('subtitleEditor.weight')}</span><input dir="ltr" value={draft.fontWeight} onChange={event => patch('fontWeight', event.target.value)} /></label>
            <label><span>{t('mediaInspector.textStyle.lineHeight')}</span><input dir="ltr" value={draft.lineHeight} onChange={event => patch('lineHeight', event.target.value)} /></label>
            {numeric(h('tracking'), 'letterSpacing')}
          </div>
          <div className="html-element-editor-colors">{color('color', h('textColor'))}{color('background', h('backgroundColor'))}</div>
        </fieldset>}
        <fieldset><legend>{h('border')}</legend>
          <div className="html-element-editor-colors">{color('borderColor', h('color'), h('borderColor'))}{numeric(h('width'), 'borderWidth')}</div>
          {select('borderStyle', h('style'), [['none', h('none')], ['solid', h('solid')], ['dashed', h('dashed')], ['dotted', h('dotted')]], h('borderStyle'))}
        </fieldset>
        {spacingFields('padding')}{spacingFields('margin')}
        <fieldset><legend>{h('layout')}</legend><div className="html-element-editor-grid">
          {select('display', h('display'), [['block', h('block')], ['inline-block', h('inlineBlock')], ['flex', 'Flex'], ['grid', 'Grid'], ['none', h('hidden')]])}
          {select('flexDirection', h('direction'), [['row', h('row')], ['column', h('column')], ['row-reverse', h('rowReverse')], ['column-reverse', h('columnReverse')]])}
          {select('justifyContent', h('distribute'), [['normal', h('normal')], ['flex-start', h('start')], ['center', h('center')], ['flex-end', h('end')], ['space-between', h('between')], ['space-around', h('around')]])}
          {select('alignItems', h('align'), [['normal', h('normal')], ['flex-start', h('start')], ['center', h('center')], ['flex-end', h('end')], ['stretch', h('stretch')]])}
          {numeric(h('gap'), 'gap')}
        </div></fieldset>
      </div>
      <footer>
        <button type="button" className="is-delete" aria-label={h('deleteElement')} disabled={saving || disabled || conflict} onClick={() => void remove()}>{t('canvasItem.delete')}</button><span />
        <button type="button" disabled={saving} onClick={cancelSelection}>{t('common.cancel')}</button>
        <button type="button" className="is-primary" disabled={saving || disabled || conflict} onClick={() => void apply()}>{t(saving ? 'subtitleEditor.saving' : 'common.save')}</button>
      </footer>
    </div>, document.body)}
  </>
}
