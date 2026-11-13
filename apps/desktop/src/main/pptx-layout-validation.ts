/**
 * [INPUT]: 实际可编辑 PPTX、源页面、Office 预览服务、隔离 Chromium 与图片 worker。
 * [OUTPUT]: 图片能力先于 Office 渲染检查；能力错误保留结构化原因，内部失败转为未完成状态；渲染真实 PPTX 并逐页对照 HTML，保存有具体页码及原稿/产物图片的校验报告。
 * [POS]: 桌面导出验收边界；只访问本机预览服务，失败不标为通过，检查不改变 PPTX 的可编辑性。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createHash, randomUUID } from 'node:crypto'
import { request } from 'node:http'
import { mkdtemp, readFile, realpath, unlink, writeFile } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { BrowserWindow, session } from 'electron'
import { desktopImages } from './image-worker'
import { imageCapabilityFailure } from '@monkeyai/protocol'
import type { SlideDeckValidation, SlideDeckValidationIssue } from '@monkeyai/host-bridge'
import { ensureOfficePreview } from './office-preview-server'
import { compareSlideLayout, visualDifference, type LayoutRect, type SlideLayout } from './pptx-layout-check'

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

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!)

export async function validatePptxLayout(input: {
  cwd: string
  manifestFile: string
  outputFile: string
  openSourcePage(ignoredFile: string): Promise<LayoutSourcePage>
  neutralize(html: string): string
}): Promise<SlideDeckValidation> {
  await desktopImages().ensure()
  const bytes = await readFile(input.outputFile)
  const outputDigest = createHash('sha256').update(bytes).digest('hex')
  const folder = await mkdtemp(join(dirname(input.manifestFile), 'pptx-validation-'))
  const reportPath = relative(input.cwd, join(folder, 'report.html')).split(sep).join('/')
  const manifest = JSON.parse(await readFile(input.manifestFile, 'utf8')) as { slides: Array<{ slide_index: number; artifact_path: string }> }
  const issues: SlideDeckValidationIssue[] = []
  const comparisons: string[] = []
  let checkedSlides = 0, unavailable = false
  let document: Awaited<ReturnType<typeof officeDocument>> | undefined
  try {
    document = await officeDocument(bytes)
    if (document.count !== manifest.slides.length) issues.push({ slide: 0, severity: 'error', code: 'page_count_mismatch', message: `原稿 ${manifest.slides.length} 页，实际 PPTX 渲染 ${document.count} 页，无法保证页面完整。` })
    for (const [index, slide] of manifest.slides.entries()) {
      if (index >= document.count) { issues.push({ slide: index + 1, severity: 'error', code: 'page_missing', message: '实际 PPTX 中缺少本页。' }); continue }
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
        issues.push(...compareSlideLayout(index + 1, original, rendered, difference))
        await Promise.all([writeFile(join(folder, `${index + 1}-source.png`), prepared.sourcePng), writeFile(join(folder, `${index + 1}-pptx.png`), renderedImage)])
        comparisons.push(`<section><h2>第 ${index + 1} 页</h2><div class="pair"><figure><figcaption>HTML 原稿</figcaption><img src="${index + 1}-source.png" alt="第 ${index + 1} 页 HTML 原稿"></figure><figure><figcaption>实际可编辑 PPTX 渲染</figcaption><img src="${index + 1}-pptx.png" alt="第 ${index + 1} 页实际 PPTX"></figure></div></section>`)
        checkedSlides++
      } catch (error) {
        const imageFailure = imageCapabilityFailure(error)
        if (imageFailure) {
          unavailable = true
          issues.push({ slide: index + 1, severity: 'warning', code: imageFailure.error, imageFailure, message: '图片组件不可用，本轮排版校验未完成；已有 PPTX 可以继续预览和下载。' })
          break
        }
        console.warn('[pptx-validation] page', index + 1, error instanceof Error ? error.message.replace(/https?:\/\/[^\s)]+/g, '[local preview]') : 'render failed')
        unavailable = true
        issues.push({ slide: index + 1, severity: 'error', code: 'page_validation_unavailable', message: '本页渲染或对照失败，未被标记为通过，请打开真实 PPTX 检查后重试。' })
      } finally {
        await source?.close()
        await unlink(safeFile).catch(() => {})
      }
    }
  } catch (error) {
    console.warn('[pptx-validation]', error instanceof Error ? error.message.replace(/https?:\/\/[^\s)]+/g, '[local preview]') : 'render failed')
    unavailable = true
    issues.push({ slide: 0, severity: 'error', code: 'validation_unavailable', message: 'Office 渲染服务未能完成实际 PPTX 的逐页校验，请重试；不能把未校验的文件标为通过。' })
  } finally { await document?.close() }
  const status: SlideDeckValidation['status'] = unavailable ? 'unavailable' : issues.some(issue => issue.severity === 'error') ? 'failed' : issues.length ? 'warning' : 'passed'
  const result: SlideDeckValidation = { version: 1, status, checkedSlides, totalSlides: manifest.slides.length, outputDigest, reportPath, issues }
  const problemPages = [...new Set(issues.filter(issue => issue.slide > 0).map(issue => issue.slide))].sort((a, b) => a - b)
  const label = { passed: '自动检查未发现明显问题', warning: '发现疑似排版差异，需要人工确认', failed: 'PPTX 已生成，存在待修复的排版问题', unavailable: 'PPTX 已生成，排版检查未完成' }[status]
  await writeFile(join(folder, 'report.json'), JSON.stringify(result, null, 2))
  await writeFile(join(folder, 'report.html'), `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'"><title>PPTX 排版校验报告</title><style>body{font:15px/1.6 system-ui,sans-serif;color:#172033;background:#f7f8fa;margin:0;padding:24px}main{max-width:1400px;margin:auto}section{margin:24px 0;padding:20px;background:white;border:1px solid #dce0e8;border-radius:12px}.pair{display:grid;grid-template-columns:1fr 1fr;gap:16px}figure{margin:0;min-width:0}img{display:block;width:100%;border:1px solid #dce0e8}figcaption{font-weight:600;margin-bottom:8px}li{margin:8px 0}.error{color:#b42318}.warning{color:#8a5000}small{color:#596579;word-break:break-all}@media(max-width:800px){.pair{grid-template-columns:1fr}body{padding:12px}}</style></head><body><main><h1>PPTX 排版校验</h1><p><strong>${label}</strong> · 已检查 ${checkedSlides}/${manifest.slides.length} 页</p><p>检查对象是实际可编辑 PPTX，不是 HTML 截图版。原生图表区域不做像素比较，图表结构由导出器检查；像素差异仅作为人工复核线索。预览渲染与 PowerPoint/WPS 的表现仍可能不同。</p><small>文件 SHA-256：${outputDigest}</small><section><h2>全部问题页</h2><p>${problemPages.length ? problemPages.map(page => `第 ${page} 页`).join('、') : issues.length ? '存在整稿问题，详见下方检查结果。' : '未发现明显问题页。'}</p><p><strong>批次修复规则：</strong>先扫描整稿、汇总全部问题页，再一次性修完所有问题页；修改单页不自动导出。每轮全部修改提交后才显式重新导出整稿并复检一次，最多 3 轮（首次检查不计入）。第 3 轮后仍有问题就停止自动修复，保留当前可编辑 PPTX、完整报告和剩余问题，仍可正常预览，由用户决定后续；不能改成图片版冒充通过。</p></section><section><h2>检查结果</h2>${issues.length ? `<ul>${issues.map(issue => `<li class="${issue.severity}">${issue.slide ? `第 ${issue.slide} 页：` : ''}${escapeHtml(issue.message)}</li>`).join('')}</ul>` : '<p>未发现明显缺页、缺字、文字越界或较大视觉差异；这不是对所有 Office 软件的像素级一致性保证。</p>'}</section>${comparisons.join('')}</main></body></html>`)
  return result
}
