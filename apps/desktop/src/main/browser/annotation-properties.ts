/**
 * [INPUT]: 当前文档的单个元素锚点、可信属性表单的有界值和保存时的界面语言。
 * [OUTPUT]: 属性回显、可暂停恢复的未保存预览、当前空文本预览判定及按保存时语言生成的属性变更说明。
 * [POS]: 不读取整页结构；只允许固定文本/样式字段，不执行 HTML、脚本或资源地址。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { annotationCopy, annotationFieldLabel } from './annotation-copy'
import type { Locale } from '../locale'

export interface AnnotationPropertyField { key: string; kind: 'text' | 'color' | 'number' | 'font' | 'weight'; unit?: string; min?: number; max?: number; group?: string }
export interface AnnotationProperties {
  tag: string
  textEditable: boolean
  values: Record<string, string>
  changes: { key: string; before: string; after: string }[]
}
export const ANNOTATION_PROPERTY_FIELDS: AnnotationPropertyField[] = [
  { key: 'text', kind: 'text' },
  { key: 'color', kind: 'color' },
  { key: 'background-color', kind: 'color' },
  { key: 'opacity', kind: 'number', min: 0, max: 1 },
  { key: 'font-family', kind: 'font' },
  { key: 'font-size', kind: 'number', unit: 'px', min: 0, max: 4096 },
  { key: 'font-weight', kind: 'weight' },
  { key: 'border-radius', kind: 'number', unit: 'px', min: 0, max: 16384 },
  { key: 'border-color', kind: 'color' },
  { key: 'border-width', kind: 'number', unit: 'px', min: 0, max: 4096 },
  { key: 'width', kind: 'number', unit: 'px', min: 0, max: 16384 },
  { key: 'height', kind: 'number', unit: 'px', min: 0, max: 16384 },
  ...['padding', 'margin'].flatMap(group => ['top', 'right', 'bottom', 'left'].map((side): AnnotationPropertyField => ({
    key: group + '-' + side,
    kind: 'number', unit: 'px', min: group === 'padding' ? 0 : -16384, max: 16384, group,
  }))),
]
export function annotationPropertyText(text: string, properties: AnnotationProperties | null | undefined, locale: Locale): string {
  const copy = annotationCopy[locale]
  const separator = locale.startsWith('zh') || locale === 'ja-JP' ? '：' : locale === 'fr-FR' ? '\u00a0: ' : ': '
  const changes = properties?.changes.map(change =>
    annotationFieldLabel(change.key, copy) + separator + (change.before || copy.empty) + ' → ' + (change.after || copy.empty)
  ) ?? []
  return [text.trim(), changes.length ? copy.changedProperties + '\n' + changes.join('\n') : ''].filter(Boolean).join('\n\n')
}

// 此函数序列化进入隔离世界；所有依赖显式传入，批注正文不作为参数。
export function annotationPropertyRuntime(resolve: (anchor: string) => Element | undefined, fields: AnnotationPropertyField[]) {
  type Target = HTMLElement | SVGElement
  type Style = { value: string; priority: string; last: string | null }
  type Original = { styles: Map<string, Style>; text?: { nodes: Text[]; values: string[]; inserted?: Text; last?: string } }
  type Entry = { element: Target; original: Record<string, string>; patch: Map<string, string>; saved: Map<string, string>; suspended?: boolean }
  const entries = new Map<string, Entry>(), originals = new Map<Target, Original>()
  let preview = true
  const textEditable = (element: Target) => element instanceof HTMLElement && !/^(INPUT|TEXTAREA|SELECT|OPTION|IMG|CANVAS|IFRAME|VIDEO|AUDIO|SCRIPT|STYLE|LINK|META|BR|HR)$/.test(element.tagName) && [...element.childNodes].every(node => node.nodeType === Node.TEXT_NODE)
  const values = (element: Target) => {
    const style = getComputedStyle(element), result: Record<string, string> = {}
    for (const field of fields) result[field.key] = field.key === 'text' ? textEditable(element) ? (element.textContent ?? '').slice(0, 2000) : '' : style.getPropertyValue(field.key).slice(0, 200)
    return result
  }
  const entry = (anchor: string) => {
    const element = resolve(anchor)
    if (!(element instanceof HTMLElement || element instanceof SVGElement) || !element.isConnected) return null
    let current = entries.get(anchor)
    if (!current || current.element !== element) {
      current = { element, original: values(element), patch: new Map(), saved: new Map() }; entries.set(anchor, current)
    }
    return current
  }
  const render = (element: Target) => {
    let original = originals.get(element)
    if (!original) { original = { styles: new Map() }; originals.set(element, original) }
    const patch = new Map<string, string>()
    if (preview) for (const current of entries.values()) if (current.element === element) for (const item of current.suspended ? current.saved : current.patch) patch.set(...item)
    for (const [key, value] of patch) {
      if (key === 'text') continue
      let before = original.styles.get(key)
      if (!before || before.last === null) {
        before = { value: element.style.getPropertyValue(key), priority: element.style.getPropertyPriority(key), last: null }; original.styles.set(key, before)
      }
      element.style.setProperty(key, value, 'important'); before.last = element.style.getPropertyValue(key)
    }
    for (const [key, before] of original.styles) if (!patch.has(key) && before.last !== null) {
      // 页面自己改写过的声明不被回滚覆盖。
      if (element.style.getPropertyValue(key) === before.last && element.style.getPropertyPriority(key) === 'important') {
        if (before.value) element.style.setProperty(key, before.value, before.priority)
        else element.style.removeProperty(key)
      }
      before.last = null
    }
    const text = patch.get('text')
    if (text !== undefined && textEditable(element)) {
      if (!original.text || original.text.last === undefined) {
        const nodes = [...element.childNodes] as Text[]
        original.text = { nodes, values: nodes.map(node => node.data) }
        if (!nodes.length) { const inserted = document.createTextNode(''); element.append(inserted); original.text.inserted = inserted; nodes.push(inserted) }
      }
      original.text.nodes.forEach((node, index) => { node.data = index === 0 ? text : '' }); original.text.last = text
    } else if (original.text?.last !== undefined) {
      if (element.textContent === original.text.last) {
        original.text.nodes.forEach((node, index) => { if (node.parentNode === element) node.data = original!.text!.values[index] ?? '' })
        original.text.inserted?.remove()
      }
      original.text.last = undefined
    }
  }
  const read = (anchor: string): AnnotationProperties | null => {
    const current = entry(anchor)
    if (!current) return null
    return {
      tag: current.element.localName, textEditable: textEditable(current.element), values: values(current.element),
      changes: fields.filter(field => current.patch.has(field.key)).map(field => ({ key: field.key, before: current.original[field.key], after: current.patch.get(field.key)! })),
    }
  }
  const update = (anchor: string, updates: Record<string, string>) => {
    const current = entry(anchor)
    if (!current || !updates || Object.keys(updates).length > fields.length) throw new Error('annotation_properties_unavailable')
    const patch = new Map(current.patch)
    for (const [key, raw] of Object.entries(updates)) {
      const field = fields.find(item => item.key === key)
      if (!field || typeof raw !== 'string' || raw.length > (key === 'text' ? 2000 : 200)) throw new Error('annotation_invalid_property')
      let value = key === 'text' ? raw : raw.trim()
      if (key === 'text') {
        if (!textEditable(current.element)) throw new Error('annotation_text_not_editable')
      } else if (!value) { patch.delete(key); continue }
      else if (field.kind === 'number') {
        const match = value.match(/^(-?(?:\d+(?:\.\d*)?|\.\d+))(px|%)?$/)
        if (!match || !Number.isFinite(Number(match[1])) || Number(match[1]) < (field.min ?? 0) || Number(match[1]) > (field.max ?? 16384) || !field.unit && match[2]) throw new Error('annotation_invalid_property')
        value = String(Number(match[1])) + (match[2] ?? field.unit ?? '')
      }
      if (key !== 'text' && (!CSS.supports(key, value) || /url\s*\(|[;{}]/i.test(value))) throw new Error('annotation_invalid_property')
      const original = current.original[key]
      if (value === original) patch.delete(key)
      else patch.set(key, value)
    }
    // 无边框和行内元素也能通过尺寸控件看到实际预览；辅助声明一起撤回。
    patch.delete('border-style'); patch.delete('display')
    if (parseFloat(patch.get('border-width') ?? '0') > 0 && (current.patch.has('border-style') || getComputedStyle(current.element).borderTopStyle === 'none')) patch.set('border-style', 'solid')
    if ((patch.has('width') || patch.has('height')) && (current.patch.has('display') || getComputedStyle(current.element).display === 'inline')) patch.set('display', 'inline-block')
    current.patch = patch; entries.delete(anchor); entries.set(anchor, current); render(current.element)
    return read(anchor)
  }
  return {
    read, update,
    hasEmptyText(anchor: string) {
      const current = entries.get(anchor), text = (current?.suspended ? current.saved : current?.patch)?.get('text')
      return preview && text !== undefined && !text.trim()
    },
    suspend(anchor: string) { const current = entries.get(anchor); if (current) { current.suspended = true; render(current.element) } },
    resume(anchor: string) { const current = entries.get(anchor); if (current) { current.suspended = false; render(current.element) } },
    checkpoint(anchor: string) { const current = entry(anchor); if (current) current.saved = new Map(current.patch) },
    rollback(anchor: string) { const current = entries.get(anchor); if (current) { current.patch = new Map(current.saved); render(current.element) } return read(anchor) },
    remove(anchor: string) { const current = entries.get(anchor); if (current) { entries.delete(anchor); render(current.element) } },
    preview(value: boolean) { preview = value; for (const element of originals.keys()) render(element) },
    dispose() { entries.clear(); for (const element of originals.keys()) render(element); originals.clear() },
  }
}
