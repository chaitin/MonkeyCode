/**
 * [INPUT]: 请求语言、设备偏好、实际可编辑 PPTX、源页面、Office 预览服务、隔离 Chromium 与图片 worker。
 * [OUTPUT]: 图片能力先于 Office 渲染检查；能力错误保留结构化原因，内部失败转为未完成状态；渲染真实 PPTX 并逐页对照 HTML，保存原始 JSON 诊断与生成语言的离线 HTML 对照报告。
 * [POS]: 桌面导出验收边界；只访问本机预览服务，失败不标为通过，检查不改变 PPTX 的可编辑性。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createHash, randomUUID } from 'node:crypto'
import { request } from 'node:http'
import { mkdtemp, readFile, realpath, unlink, writeFile } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, session } from 'electron'
import { desktopImages } from './image-worker'
import { imageCapabilityFailure } from '@monkeyai/protocol'
import type { SlideDeckValidation } from '@monkeyai/host-bridge'
import { ensureOfficePreview } from './office-preview-server'
import { compareSlideLayout, visualDifference, type LayoutFinding, type LayoutRect, type SlideLayout } from './pptx-layout-check'
import { isDesktopLocale, type DesktopLocale } from '@monkeyai/protocol/desktop-locale'
import { readPrefs } from './prefs'
import { resolveLocale } from './locale'
import { escapeHtml, layoutReportHtml, validationIssue } from './pptx-layout-report'

export interface LayoutSourcePage {
  goto(url: string): Promise<void>
  evaluate(fn: (...args: never[]) => unknown, ...args: unknown[]): Promise<unknown>
  capture(bounds: LayoutRect): Promise<Uint8Array>
  close(): Promise<void>
}

interface SourceLayout extends SlideLayout { bounds: LayoutRect }
interface RenderedLayout extends SlideLayout { image: string }
interface PdfTextItem { str: string; width: number; height: number; transform: number[]; fontName: string }
interface PdfPage {
  getViewport(options: { scale: number }): { width: number; height: number; transform: number[] }
  getTextContent(): Promise<{ items: PdfTextItem[]; styles: Record<string, { ascent?: number }> }>
  render(options: unknown): { promise: Promise<void> }
  cleanup(): void
}
interface PdfLibrary {
  GlobalWorkerOptions: { workerSrc: string }
  getDocument(options: unknown): { promise: Promise<{ numPages: number; getPage(index: number): Promise<PdfPage> }> }
  Util: { transform(a: number[], b: number[]): number[] }
}
type ValidationWindow = Window & { __pptxLayout?: { pdf: Awaited<ReturnType<PdfLibrary['getDocument']>['promise']>; library: PdfLibrary } }

async function sourceLayout(): Promise<SourceLayout> {
  await document.fonts.ready
  await Promise.all([...document.images].map(image => image.decode()))
  const root = document.querySelector('[data-ppt-slide]') ?? document.querySelector('.slide') ?? document.body
  const bounds = root.getBoundingClientRect()
  if (bounds.width <= 0 || bounds.height <= 0 || bounds.left < 0 || bounds.top < 0 || bounds.right > innerWidth + 1 || bounds.bottom > innerHeight + 1) throw new Error('Source slide bounds exceed the validation viewport')
  const rect = (value: DOMRect): LayoutRect => ({ x: value.left - bounds.left, y: value.top - bounds.top, width: value.width, height: value.height })
  const masks = [...root.querySelectorAll('[data-ppt-chart]')].map(element => rect(element.getBoundingClientRect()))
  const texts: SlideLayout['texts'] = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let node: Node | null
  while ((node = walker.nextNode())) {
    const parent = node.parentElement
    const text = node.textContent ?? ''
    if (!text.trim() || !parent || parent.closest('script,style,[data-ppt-chart]')) continue
    let visible = true
    for (let element: Element | null = parent; element; element = element.parentElement) {
      const style = getComputedStyle(element)
      if (style.display === 'none' || style.visibility !== 'visible' || Number(style.opacity) === 0) { visible = false; break }
      if (element === root) break
    }
    if (!visible) continue
    const range = document.createRange()
    range.selectNodeContents(node)
    const lines = [...range.getClientRects()].filter(line => line.width > 0 && line.height > 0)
    const box = range.getBoundingClientRect()
    if (!lines.length || box.right <= bounds.left || box.left >= bounds.right || box.bottom <= bounds.top || box.top >= bounds.bottom) continue
    texts.push({ text, ...rect(box), lines: new Set(lines.map(line => Math.round(line.top / 2))).size })
  }
  return { width: bounds.width, height: bounds.height, bounds: { x: Math.floor(bounds.left), y: Math.floor(bounds.top), width: Math.ceil(bounds.width), height: Math.ceil(bounds.height) }, texts, masks }
}

async function loadPdf(id: string, token: string): Promise<number> {
  const base = `/p/${id}`
  const ready = new Promise<string>((resolve, reject) => {
    const events = new EventSource(`${base}/events?t=${encodeURIComponent(token)}`)
    events.addEventListener('ready', event => {
      events.close()
      const value = JSON.parse((event as MessageEvent).data) as { mime: string; docUrl: string }
      const url = new URL(value.docUrl, location.origin)
      if (value.mime !== 'application/pdf' || url.origin !== location.origin || url.pathname !== `${base}/doc`) reject(new Error('Office render returned an invalid PDF URL or MIME type'))
      else resolve(url.href)
    })
    events.addEventListener('error', () => { events.close(); reject(new Error('Office render event stream failed')) })
  })
  const [url, library] = await Promise.all([ready, import(/* @vite-ignore */ new URL('/vendor/pdf.js', location.origin).href) as Promise<PdfLibrary>])
  library.GlobalWorkerOptions.workerSrc = '/vendor/pdf.worker.js'
  const pdf = await library.getDocument({ url, isEvalSupported: false, maxImageSize: 16_000_000, stopAtErrors: true }).promise
  ;(window as ValidationWindow).__pptxLayout = { pdf, library }
  return pdf.numPages
}

async function renderPdfPage(index: number): Promise<RenderedLayout> {
  const state = (window as ValidationWindow).__pptxLayout
  if (!state) throw new Error('Office render PDF is not ready')
  const page = await state.pdf.getPage(index)
  try {
    const original = page.getViewport({ scale: 1 })
    const viewport = page.getViewport({ scale: 960 / original.width })
    const canvas = document.createElement('canvas')
    canvas.width = Math.ceil(viewport.width)
    canvas.height = Math.ceil(viewport.height)
    if (canvas.width * canvas.height > 2_000_000) throw new Error('Office render page exceeds the validation pixel budget')
    await page.render({ canvasContext: canvas.getContext('2d'), viewport, background: 'rgb(255,255,255)' }).promise
    const content = await page.getTextContent()
    const texts: SlideLayout['texts'] = content.items.filter(item => typeof item.str === 'string' && item.str.trim()).map(item => {
      const transform = state.library.Util.transform(viewport.transform, item.transform)
      const height = Math.hypot(transform[2]!, transform[3]!) || item.height * viewport.width / original.width
      const ascent = content.styles[item.fontName]?.ascent ?? 0.8
      return { text: item.str, x: transform[4]!, y: transform[5]! - height * ascent, width: item.width * viewport.width / original.width, height }
    })
    return { width: viewport.width, height: viewport.height, texts, masks: [], image: canvas.toDataURL('image/png').split(',')[1]! }
  } finally { page.cleanup() }
}

function serviceRequest(url: string, method: 'POST' | 'DELETE', bytes?: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = request(url, { method, headers: bytes ? { 'x-filename': 'presentation.pptx', 'content-type': 'application/octet-stream', 'content-length': bytes.length } : undefined }, response => {
      response.resume()
      response.on('end', () => response.statusCode && response.statusCode >= 200 && response.statusCode < 300 ? resolve() : reject(new Error('Office validation document request failed')))
      response.on('error', reject)
    })
    req.setTimeout(method === 'DELETE' ? 5_000 : 120_000, () => req.destroy(new Error('Office validation document request timed out')))
    req.on('error', reject)
    req.end(bytes)
  })
}

async function officeDocument(bytes: Buffer) {
  const endpoint = await ensureOfficePreview()
  const origin = new URL(endpoint.baseUrl)
  if (origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1') throw new Error('Office validation endpoint must use loopback HTTP')
  const id = randomUUID().replaceAll('-', '')
  const url = `${origin.origin}/p/${id}?t=${encodeURIComponent(endpoint.token)}`
  const ses = session.fromPartition(`pptx-validation-${id}`)
  const allowed = new Set(['/healthz', '/vendor/pdf.js', '/vendor/pdf.worker.js', `/p/${id}/events`, `/p/${id}/doc`])
  ses.webRequest.onBeforeRequest((details, callback) => {
    const target = new URL(details.url)
    callback({ cancel: !(target.origin === origin.origin && allowed.has(target.pathname)) })
  })
  ses.setPermissionRequestHandler((_contents, _permission, respond) => respond(false))
  const win = new BrowserWindow({ show: false, width: 1000, height: 600, webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', event => event.preventDefault())
  win.webContents.on('will-redirect', event => event.preventDefault())
  const timer = setTimeout(() => { if (!win.isDestroyed()) win.destroy() }, 180_000)
  const close = async () => {
    clearTimeout(timer)
    if (!win.isDestroyed()) win.destroy()
    await serviceRequest(url, 'DELETE').catch(() => {})
  }
  try {
    await win.loadURL(`${origin.origin}/healthz?t=${encodeURIComponent(endpoint.token)}`)
    await serviceRequest(url, 'POST', bytes)
    const count = await win.webContents.executeJavaScript(`(${loadPdf.toString()})(${JSON.stringify(id)},${JSON.stringify(endpoint.token)})`, false) as number
    if (!Number.isInteger(count) || count < 1 || count > 500) throw new Error('Office render returned an invalid page count')
    return { count, render: (index: number) => win.webContents.executeJavaScript(`(${renderPdfPage.toString()})(${index})`, false) as Promise<RenderedLayout>, close }
  } catch (error) { await close(); throw error }
}

export async function validatePptxLayout(input: {
  language?: DesktopLocale
  cwd: string
  manifestFile: string
  outputFile: string
  openSourcePage(ignoredFile: string): Promise<LayoutSourcePage>
  neutralize(html: string): string
}): Promise<SlideDeckValidation> {
  const locale = isDesktopLocale(input.language) ? input.language : resolveLocale(readPrefs().locale, app.getLocale())
  await desktopImages().ensure()
  const bytes = await readFile(input.outputFile)
  const outputDigest = createHash('sha256').update(bytes).digest('hex')
  const folder = await mkdtemp(join(dirname(input.manifestFile), 'pptx-validation-'))
  const reportPath = relative(input.cwd, join(folder, 'report.html')).split(sep).join('/')
  const manifest = JSON.parse(await readFile(input.manifestFile, 'utf8')) as { slides: Array<{ slide_index: number; artifact_path: string }> }
  const findings: LayoutFinding[] = []
  const comparisonPages: number[] = []
  let checkedSlides = 0, unavailable = false
  let document: Awaited<ReturnType<typeof officeDocument>> | undefined
  try {
    document = await officeDocument(bytes)
    if (document.count !== manifest.slides.length) findings.push({ slide: 0, severity: 'error', code: 'page_count_mismatch', expected: manifest.slides.length, actual: document.count })
    for (const [index, slide] of manifest.slides.entries()) {
      if (index >= document.count) { findings.push({ slide: index + 1, severity: 'error', code: 'page_missing' }); continue }
      let source: LayoutSourcePage | undefined
      // 生成的安全副本只存在于受管报告目录，保留原目录的相对资源定位由 base 指定。
      const safeFile = join(folder, `source-${index + 1}.html`)
      try {
        const file = await realpath(join(slide.artifact_path, 'index.html'))
        const rel = relative(input.cwd, file)
        if (rel.startsWith('..') || rel.startsWith(sep) || slide.slide_index !== index + 1) throw new Error('Source slide is outside the workspace or has an invalid index')
        const html = input.neutralize(await readFile(file, 'utf8')).replace(/<base\b[^>]*>/gi, '')
        const base = `<base href="${escapeHtml(pathToFileURL(dirname(file) + sep).href)}">`
        await writeFile(safeFile, /<head\b/i.test(html) ? html.replace(/<head\b[^>]*>/i, match => `${match}${base}`) : `${base}${html}`)
        source = await input.openSourcePage(safeFile)
        await source.goto(pathToFileURL(safeFile).href)
        const original = await source.evaluate(sourceLayout) as SourceLayout
        const rendered = await document.render(index + 1)
        const sourceImage = Buffer.from(await source.capture(original.bounds))
        const renderedImage = Buffer.from(rendered.image, 'base64')
        const prepared = await desktopImages().request({ type: 'preparePptxImages', source: sourceImage, rendered: renderedImage })
        const a = Buffer.from(prepared.sourceBitmap), b = Buffer.from(prepared.renderedBitmap)
        const masks = original.masks.map(mask => ({ x: mask.x / original.width, y: mask.y / original.height, width: mask.width / original.width, height: mask.height / original.height }))
        const difference = visualDifference(a, b, 960, 540, masks)
        findings.push(...compareSlideLayout(index + 1, original, rendered, difference))
        await Promise.all([writeFile(join(folder, `${index + 1}-source.png`), prepared.sourcePng), writeFile(join(folder, `${index + 1}-pptx.png`), renderedImage)])
        comparisonPages.push(index + 1)
        checkedSlides++
      } catch (error) {
        const imageFailure = imageCapabilityFailure(error)
        if (imageFailure) {
          unavailable = true
          findings.push({ slide: index + 1, severity: 'warning', code: imageFailure.error, imageFailure })
          break
        }
        console.warn('[pptx-validation] page', index + 1, error instanceof Error ? error.message.replace(/https?:\/\/[^\s)]+/g, '[local preview]') : 'render failed')
        unavailable = true
        findings.push({ slide: index + 1, severity: 'error', code: 'page_validation_unavailable' })
      } finally {
        await source?.close()
        await unlink(safeFile).catch(() => {})
      }
    }
  } catch (error) {
    console.warn('[pptx-validation]', error instanceof Error ? error.message.replace(/https?:\/\/[^\s)]+/g, '[local preview]') : 'render failed')
    unavailable = true
    findings.push({ slide: 0, severity: 'error', code: 'validation_unavailable' })
  } finally { await document?.close() }
  const issues = findings.map(validationIssue)
  const status: SlideDeckValidation['status'] = unavailable ? 'unavailable' : issues.some(issue => issue.severity === 'error') ? 'failed' : issues.length ? 'warning' : 'passed'
  const result: SlideDeckValidation = { version: 1, status, checkedSlides, totalSlides: manifest.slides.length, outputDigest, reportPath, issues }
  await writeFile(join(folder, 'report.json'), JSON.stringify(result, null, 2))
  await writeFile(join(folder, 'report.html'), layoutReportHtml(locale, result, findings, comparisonPages))
  return result
}
