/**
 * [INPUT]: 内置字体 CSS、所需文本和隔离 Chromium 页面或 WebContents。
 * [OUTPUT]: 按需注册字体并核对实际文本节点的字形来源，拒绝未加载或缺字回退；可关联记录字体加载、核验和清理阶段。
 * [POS]: 海报/HTML 离屏截图的字体一致性边界；不改写用户 Artifact。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { PreviewTrace } from '@monkeyai/capability-kit'

export interface PosterFontContents {
  executeJavaScript(code: string): Promise<unknown>
  debugger: { isAttached(): boolean; attach(version?: string): void; detach(): void; sendCommand(method: string, params?: Record<string, unknown>): Promise<unknown> }
}

export interface PosterFontFace {
  family: string
  source: string
  css: string
  unicodeRange?: string
}
export interface PosterFontTarget { id: string; parent: string; family: string; text: string; weight: string; style: string }
interface PlatformFont { familyName: string; isCustomFont: boolean; glyphCount: number }
interface DomNode { nodeId: number; nodeType: number; nodeValue?: string; attributes?: string[]; children?: DomNode[]; contentDocument?: DomNode }

export function parsePosterFontFaces(css: string): PosterFontFace[] {
  return [...css.matchAll(/@font-face\s*\{([^}]+)\}/g)].map(([, body]) => {
    const family = /font-family\s*:\s*([^;]+)/.exec(body!)?.[1]?.trim().replace(/^(['"])(.*)\1$/, '$2')
    const source = /url\(\s*['"]?([^)'"\s]+)['"]?\s*\)/.exec(body!)?.[1]
    if (!family || !source) throw new Error('内置字体声明缺少字族或资源路径')
    const unicodeRange = /unicode-range\s*:\s*([^;]+)/.exec(body!)?.[1]
    return { family, source, css: `@font-face{${body}}`, ...(unicodeRange ? { unicodeRange } : {}) }
  })
}

export function fontFaceCoversText(face: PosterFontFace, text: string): boolean {
  if (!face.unicodeRange) return true
  const ranges = face.unicodeRange.split(',').map(value => {
    const [low, high = low] = value.trim().replace(/^U\+/i, '').split('-')
    return [parseInt(low!.replaceAll('?', '0'), 16), parseInt(high!.replaceAll('?', 'F'), 16)] as const
  })
  return [...text].some(character => ranges.some(([low, high]) => character.codePointAt(0)! >= low && character.codePointAt(0)! <= high))
}

// 这些函数会在隔离页面执行，必须保持自包含。
function collectTargets(families: string[]): PosterFontTarget[] {
  const targets: PosterFontTarget[] = []
  let parentId = 0
  const visit = (doc: Document) => {
    const walker = doc.createTreeWalker(doc.body ?? doc.documentElement, NodeFilter.SHOW_TEXT)
    const parents = new Map<Element, string>()
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent?.trim(), parent = node.parentElement
      if (!text || !parent || ['STYLE', 'SCRIPT', 'NOSCRIPT'].includes(parent.tagName) || !parent.getClientRects().length) continue
      const style = doc.defaultView!.getComputedStyle(parent)
      if (style.visibility !== 'visible' || style.opacity === '0') continue
      const family = style.fontFamily.split(',')[0]!.trim().replace(/^(['"])(.*)\1$/, '$2')
      if (!families.includes(family)) continue
      let id = parents.get(parent)
      if (!id) { id = String(parentId++); parents.set(parent, id); parent.setAttribute('data-monkeyai-font-target', id) }
      targets.push({ id: String(targets.length), parent: id, family, text, weight: style.fontWeight, style: style.fontStyle })
      if (targets.length > 256) throw new Error('字体核验文本节点过多，请拆分页面后重新预览')
    }
    for (const frame of doc.querySelectorAll('iframe')) if (frame.contentDocument) visit(frame.contentDocument)
  }
  visit(document)
  return targets
}

async function installFonts(css: string, targets: PosterFontTarget[]): Promise<void> {
  const pending: Promise<unknown>[] = []
  const visit = (doc: Document) => {
    const root = doc.head ?? doc.documentElement
    const style = doc.createElement('style')
    style.setAttribute('data-monkeyai-render-fonts', '')
    style.textContent = css
    root.append(style)
    for (const target of targets) {
      const parent = doc.querySelector(`[data-monkeyai-font-target="${target.parent}"]`)
      if (!parent) continue
      const descriptor = `${target.style} ${target.weight} 16px ${JSON.stringify(target.family)}`
      pending.push(doc.fonts.load(descriptor, target.text).then(faces => {
        if (!faces.length || faces.some(face => face.status !== 'loaded')) throw new Error(`内置字体未加载：${target.family}`)
      }))
      const probe = doc.createElement('span')
      probe.setAttribute('data-monkeyai-font-probe', target.id)
      probe.style.cssText = 'position:fixed!important;left:-100000px!important;top:0!important;white-space:pre!important;display:inline-block!important;visibility:visible!important;pointer-events:none'
      probe.style.setProperty('font-family', JSON.stringify(target.family), 'important')
      probe.style.setProperty('font-weight', target.weight, 'important')
      probe.style.setProperty('font-style', target.style, 'important')
      probe.textContent = target.text
      doc.body.append(probe)
    }
    for (const frame of doc.querySelectorAll('iframe')) if (frame.contentDocument) visit(frame.contentDocument)
  }
  visit(document)
  await Promise.all(pending)
}

async function cleanup(document: Document): Promise<void> {
  const visit = (doc: Document) => {
    doc.querySelectorAll('[data-monkeyai-font-probe]').forEach(node => node.remove())
    doc.querySelectorAll('[data-monkeyai-font-target]').forEach(node => node.removeAttribute('data-monkeyai-font-target'))
    for (const frame of doc.querySelectorAll('iframe')) if (frame.contentDocument) visit(frame.contentDocument)
  }
  visit(document)
}

/** 用独立探针识别字库实际名称，再核对原文本节点；CSS family 或 fonts.check 不能证明无缺字回退。 */
export async function preparePosterFonts(
  contents: PosterFontContents,
  families: string[],
  loadCss: (targets: PosterFontTarget[]) => string,
  trace?: PreviewTrace,
): Promise<void> {
  const step = <T>(stage: string, run: () => T | Promise<T>): Promise<T> => trace ? trace.step(stage, run) : Promise.resolve().then(run)
  const targets = await step('fonts-collect', () => contents.executeJavaScript(`(${collectTargets.toString()})(${JSON.stringify(families)})`)) as PosterFontTarget[]
  trace?.event('fonts-collect', 'metadata', { target_count: targets.length })
  if (!targets.length) return
  await step('fonts-install', () => contents.executeJavaScript(`(${installFonts.toString()})(${JSON.stringify(loadCss(targets))},${JSON.stringify(targets)})`))
  const debug = contents.debugger
  const attached = !debug.isAttached()
  if (attached) await step('fonts-debugger-attach', () => debug.attach('1.3'))
  try {
    await step('fonts-dom-enable', () => debug.sendCommand('DOM.enable'))
    await step('fonts-css-enable', () => debug.sendCommand('CSS.enable'))
    const { root } = await step('fonts-dom-document', () => debug.sendCommand('DOM.getDocument', { depth: -1, pierce: true })) as { root: DomNode }
    const original = new Map<string, number[]>(), probes = new Map<string, number>()
    const walk = (node: DomNode) => {
      const attrs = node.attributes ?? []
      const attribute = (name: string) => { const index = attrs.indexOf(name); return index < 0 ? undefined : attrs[index + 1] }
      const parent = attribute('data-monkeyai-font-target'), probe = attribute('data-monkeyai-font-probe')
      if (parent !== undefined) {
        for (const child of node.children ?? []) if (child.nodeType === 3 && child.nodeValue?.trim()) {
          const key = `${parent}\0${child.nodeValue.trim()}`
          original.set(key, [...original.get(key) ?? [], child.nodeId])
        }
      }
      if (probe !== undefined) {
        const text = node.children?.find(child => child.nodeType === 3 && child.nodeValue?.trim())
        if (text) probes.set(probe, text.nodeId)
      }
      for (const child of node.children ?? []) walk(child)
      if (node.contentDocument) walk(node.contentDocument)
    }
    walk(root)
    const fonts = async (nodeId: number) => (await step('fonts-platform-fonts', () => debug.sendCommand('CSS.getPlatformFontsForNode', { nodeId })) as { fonts: PlatformFont[] }).fonts.filter(font => font.glyphCount > 0)
    const permittedEmoji = (font: PlatformFont, text: string) => /emoji/i.test(font.familyName) && /\p{Extended_Pictographic}/u.test(text)
    for (const target of targets) {
      const probeId = probes.get(target.id), nodes = original.get(`${target.parent}\0${target.text}`)
      if (probeId === undefined || !nodes?.length) throw new Error(`字体核验未完成：${target.family}，文本节点已变化`)
      const expected = await fonts(probeId)
      const customFamilies = new Set(expected.filter(font => font.isCustomFont).map(font => font.familyName))
      if (!customFamilies.size || expected.some(font => !font.isCustomFont && !permittedEmoji(font, target.text))) throw new Error(`内置字体缺字或发生回退：${target.family}；文字：${target.text.slice(0, 80)}。请为该文字选择支持其语言的字体后重新截图。`)
      for (const nodeId of nodes) {
        const actual = await fonts(nodeId)
        if (!actual.length || actual.some(font => !(font.isCustomFont && customFamilies.has(font.familyName)) && !permittedEmoji(font, target.text))) throw new Error(`内置字体未实际生效：${target.family}；文字：${target.text.slice(0, 80)}。请修正字体覆盖规则后重新截图。`)
      }
    }
  } finally {
    if (debug.isAttached()) await step('fonts-debugger-detach', () => debug.detach())
    await step('fonts-cleanup', () => contents.executeJavaScript(`(${cleanup.toString()})(document)`))
  }
}

export { cleanup as cleanupPosterFonts }
