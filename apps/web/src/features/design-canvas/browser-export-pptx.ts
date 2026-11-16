/**
 * [INPUT]: 依赖设计命令、受保护文件读取与浏览器 PPTX 打包引擎。
 * [OUTPUT]: 导出图片版或浏览器幻灯片交付文件。
 * [POS]: 浏览器打包适配；远程图片截图由执行端渲染，正文走文件通道；完成或失败释放素材代理，文件保存留在控制端。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { HtmlCanvasNode } from '@monkeyai/protocol'
import { connect } from '@/services/acp'
import { clientFiles } from '@/services/acp/files'
import { hydrateHtmlAssets } from '@/entities/design-canvas/html-artifact'
import { useAuth } from '@/entities/account/store'
import { host, windowTarget } from '@/services/host'
import { designCall } from '@/services/design'

const PPTX_ENGINE_PATH = '/pptx-export/dom-to-pptx.bundle.js'

export type PptxExportMode = 'editable' | 'image'
export type PptxExportProgress = { phase: 'preparing' | 'rendering' | 'packaging' | 'validating' | 'saving'; completed: number; total: number }

interface DomToPptxWindow extends Window {
  domToPptx?: { exportToPptx: (slides: Element[], options: Record<string, unknown>) => Promise<Blob> }
}

function frame(): HTMLIFrameElement {
  const value = document.createElement('iframe')
  value.style.cssText = 'position:fixed;left:-10000px;top:0;width:1920px;height:1080px;border:0;visibility:hidden;pointer-events:none'
  return value
}

function loaded(value: HTMLIFrameElement): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error('pptx_render_timeout')), 30_000)
    value.addEventListener('load', () => { clearTimeout(timer); resolve() }, { once: true })
  })
}

function safeHtml(content: string): string {
  return content
    .replace(/<script\b(?![^>]*type\s*=\s*["']application\/json["'])[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
}

async function styledSlide(content: string, index: number): Promise<string> {
  const source = frame()
  try {
    const ready = loaded(source)
    source.srcdoc = safeHtml(content)
    document.body.append(source)
    await ready
    const doc = source.contentDocument
    const view = source.contentWindow
    if (!doc || !view) throw new Error('pptx_render_unavailable')
    await doc.fonts.ready
    await Promise.all([...doc.images].map(image => image.complete ? Promise.resolve() : new Promise<void>(resolve => {
      image.addEventListener('load', () => resolve(), { once: true })
      image.addEventListener('error', () => resolve(), { once: true })
    })))
    if ([...doc.images].some(image => !image.complete || image.naturalWidth === 0)) throw new Error(`slide_${index}_has_unavailable_image`)
    const root = doc.querySelector('[data-ppt-slide]') ?? doc.querySelector('.slide') ?? doc.body
    if (!root.textContent?.trim()) throw new Error(`slide_${index}_has_no_editable_text`)
    const clone = root.cloneNode(true) as HTMLElement
    const originals = [root, ...root.querySelectorAll('*')]
    const copies = [clone, ...clone.querySelectorAll('*')]
    const rootRect = root.getBoundingClientRect()
    for (let i = 0; i < originals.length; i++) {
      const original = originals[i] as HTMLElement
      const copy = copies[i] as HTMLElement
      if (['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'LINK', 'FORM'].includes(original.tagName)) {
        copy.remove()
        continue
      }
      const rect = original.getBoundingClientRect()
      if (i > 0 && (rect.right <= rootRect.left || rect.left >= rootRect.right || rect.bottom <= rootRect.top || rect.top >= rootRect.bottom)) {
        copy.remove()
        continue
      }
      for (const attribute of [...copy.attributes]) {
        if (/^on/i.test(attribute.name) || ['href', 'action', 'formaction'].includes(attribute.name.toLowerCase())) copy.removeAttribute(attribute.name)
      }
      const computed = view.getComputedStyle(original)
      copy.setAttribute('style', [...computed].map(property => `${property}:${computed.getPropertyValue(property)};`).join(''))
      const freezesLayout = (original === root || original.children.length > 0)
        && ['block', 'flex', 'grid', 'inline-block', 'table', 'table-row', 'table-cell'].includes(computed.display)
        && computed.transform === 'none' && rect.width > 0 && rect.height > 0
      if (freezesLayout) {
        // Computed CSS alone can reflow after stylesheets are removed; preserve the browser-measured container box.
        copy.style.boxSizing = 'border-box'
        copy.style.width = `${rect.width}px`
        copy.style.height = `${rect.height}px`
        copy.style.minWidth = copy.style.maxWidth = `${rect.width}px`
        copy.style.minHeight = copy.style.maxHeight = `${rect.height}px`
      }
      if (original.textContent?.trim() && original.children.length === 0) {
        const range = doc.createRange()
        range.selectNodeContents(original)
        const lines = [...range.getClientRects()].filter(line => line.width > 0 && line.height > 0)
        const lineTops = new Set(lines.map(line => Math.round(line.top * 2) / 2))
        if (lineTops.size === 1) copy.setAttribute('data-ppt-nowrap', 'true')
        if (lines.length) {
          const textWidth = Math.max(...lines.map(line => line.right)) - Math.min(...lines.map(line => line.left))
          const textHeight = Math.max(...lines.map(line => line.bottom)) - Math.min(...lines.map(line => line.top))
          const availableWidth = rect.width - parseFloat(computed.paddingLeft) - parseFloat(computed.paddingRight)
          const availableHeight = rect.height - parseFloat(computed.paddingTop) - parseFloat(computed.paddingBottom)
          const widthScale = lineTops.size === 1 && availableWidth > 0 ? availableWidth / (textWidth * 1.08) : 1
          const heightScale = availableHeight > 0 ? availableHeight / (textHeight * 1.08) : 1
          const scale = Math.max(0.8, Math.min(1, widthScale, heightScale))
          const fontSize = parseFloat(computed.fontSize)
          if (scale < 0.995 && Number.isFinite(fontSize)) copy.style.fontSize = `${fontSize * scale}px`
        }
        range.detach()
      }
      if (original.tagName === 'IMG' && copy.tagName === 'IMG') {
        const sourceImage = original as HTMLImageElement
        ;(copy as HTMLImageElement).src = sourceImage.currentSrc || sourceImage.src
      }
    }
    const body = view.getComputedStyle(doc.body)
    const html = view.getComputedStyle(doc.documentElement)
    const background = body.backgroundColor === 'rgba(0, 0, 0, 0)' ? html.backgroundColor : body.backgroundColor
    return `<section class="slide" data-slide="${index}" style="position:absolute;left:0;top:0;width:1920px;height:1080px;overflow:hidden;background:${background}">${clone.outerHTML}</section>`
  } finally {
    source.remove()
  }
}

async function rasterizeInlineSvg(doc: Document): Promise<void> {
  for (const svg of [...doc.querySelectorAll('svg')]) {
    const rect = svg.getBoundingClientRect()
    const width = Math.max(1, Math.round(rect.width || Number(svg.getAttribute('width')) || 1))
    const height = Math.max(1, Math.round(rect.height || Number(svg.getAttribute('height')) || 1))
    const markup = new XMLSerializer().serializeToString(svg)
    const source = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`
    const image = new Image()
    image.decoding = 'sync'
    const ready = new Promise<void>((resolve, reject) => {
      image.onload = () => resolve()
      image.onerror = () => reject(new Error('pptx_svg_render_failed'))
    })
    image.src = source
    await ready
    const scale = Math.min(2, Math.sqrt(16_000_000 / (width * height)))
    const canvas = doc.createElement('canvas')
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('pptx_svg_render_failed')
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    const replacement = doc.createElement('img')
    replacement.src = canvas.toDataURL('image/png')
    replacement.alt = svg.getAttribute('aria-label') ?? ''
    replacement.setAttribute('style', svg.getAttribute('style') ?? '')
    replacement.style.width = `${width}px`
    replacement.style.height = `${height}px`
    for (const attribute of ['class', 'data-ppt-chart-id', 'data-ppt-chart-spec']) {
      const value = svg.getAttribute(attribute)
      if (value !== null) replacement.setAttribute(attribute, value)
    }
    svg.replaceWith(replacement)
  }
}

function imageSlide(imageUrl: string, index: number): string {
  if (!/^data:image\/(?:png|jpeg|webp);base64,/i.test(imageUrl) || /[<>"'\s]/.test(imageUrl)) throw new Error(`pptx_slide_preview_unavailable: ${index}`)
  return `<section class="slide" data-slide="${index}" style="position:absolute;left:0;top:0;width:1920px;height:1080px;overflow:hidden;background:#fff"><img src="${imageUrl}" alt="Slide ${index}" style="position:absolute;inset:0;width:1920px;height:1080px;display:block;object-fit:fill"></section>`
}

function download(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

export async function exportSlideDeckInBrowser(input: {
  sessionId: string
  designPath: string
  nodes: HtmlCanvasNode[]
  fileName: string
  mode: PptxExportMode
  onProgress?: (progress: PptxExportProgress) => void
}): Promise<{ saved: true; slideCount: number }> {
  const slides = input.nodes.filter(node => !node.hidden && node.slideIndex !== undefined).sort((a, b) => a.slideIndex! - b.slideIndex!)
  if (!slides.length || slides.some((node, index) => node.slideIndex !== index + 1)) throw new Error('invalid_pptx_slide_order')
  if (slides.some(node => node.draft)) throw new Error('pptx_slide_not_committed')
  const agent = await connect()
  const read = (path: string) => clientFiles.preview(agent, { sessionId: input.sessionId, path })
  const resourceUrls: string[] = []
  let finished = false
  const link = async (path: string) => {
    const url = await clientFiles.resourceUrl(agent, { sessionId: input.sessionId, path })
    if (finished) clientFiles.releaseResource(url)
    else resourceUrls.push(url)
    return url
  }
  const accountId = useAuth.getState().account?.id
  const canRenderImage = input.mode === 'image' && host.kind === 'electron' && Boolean(accountId) && typeof host.htmlPreview.render === 'function'
  const fragments: string[] = []
  let exporter: HTMLIFrameElement | undefined
  try {
    if (input.mode === 'image') input.onProgress?.({ phase: 'rendering', completed: 0, total: slides.length })
    for (const [index, node] of slides.entries()) {
      const entry = `${input.designPath}/${node.entry}`
      if (input.mode === 'image') {
        let imageUrl: string | undefined
        if (windowTarget()?.transport === 'relay') {
          const result = await designCall<{ path: string }>('canvas_render_slide', { sessionId: input.sessionId, nodeId: node.id })
          const preview = await read(result.path)
          if (preview.kind === 'image') imageUrl = preview.imageUrl
        } else if (canRenderImage && accountId) {
          const source = await read(entry)
          if (source.kind !== 'html' || !source.content) throw new Error('pptx_slide_not_committed')
          const content = await hydrateHtmlAssets(entry, source.content, read, link)
          try {
            imageUrl = await host.htmlPreview.render({ accountId, sessionId: input.sessionId }, entry, content, 1920, 1080)
          } catch {
            throw new Error(`pptx_slide_render_failed: ${index + 1}`)
          }
        } else if (node.preview) {
          const preview = await read(`${input.designPath}/${node.preview}`)
          if (preview.kind === 'image') imageUrl = preview.imageUrl
        }
        if (!imageUrl) throw new Error(`pptx_slide_preview_unavailable: ${index + 1}`)
        fragments.push(imageSlide(imageUrl, index + 1))
        input.onProgress?.({ phase: 'rendering', completed: index + 1, total: slides.length })
        continue
      }
      const preview = await read(entry)
      if (preview.kind !== 'html' || !preview.content) throw new Error('pptx_slide_not_committed')
      fragments.push(await styledSlide(await hydrateHtmlAssets(entry, preview.content, read, link), index + 1))
    }
    input.onProgress?.({ phase: 'packaging', completed: slides.length, total: slides.length })
    exporter = frame()
    const ready = loaded(exporter)
    exporter.srcdoc = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;width:1920px;height:1080px;overflow:hidden}</style></head><body>${fragments.join('')}</body></html>`
    document.body.append(exporter)
    await ready
    const win = exporter.contentWindow as DomToPptxWindow | null
    const doc = exporter.contentDocument
    if (!win || !doc) throw new Error('pptx_render_unavailable')
    const script = doc.createElement('script')
    const scriptReady = new Promise<void>((resolve, reject) => {
      script.onload = () => resolve()
      script.onerror = () => reject(new Error('pptx_export_engine_unavailable'))
    })
    script.src = PPTX_ENGINE_PATH
    doc.head.append(script)
    await scriptReady
    if (!win.domToPptx?.exportToPptx) throw new Error('pptx_export_engine_unavailable')
    for (const element of doc.querySelectorAll('*')) {
      const className = element.className as unknown as { baseVal?: string } | string | undefined
      if (typeof className !== 'string') Object.defineProperty(element, 'className', { value: className?.baseVal ?? '', configurable: true })
    }
    if ([...doc.images].some(image => !image.complete || image.naturalWidth === 0)) throw new Error('pptx_slide_preview_unavailable')
    if (input.mode === 'editable') await rasterizeInlineSvg(doc)
    const blob = await win.domToPptx.exportToPptx([...doc.querySelectorAll('body > section.slide')], {
      fileName: input.fileName,
      skipDownload: true,
      autoEmbedFonts: true,
      svgAsVector: true,
    })
    if (!blob || typeof blob.size !== 'number' || blob.size < 1000) throw new Error('invalid_pptx_result')
    download(blob as Blob, input.fileName)
    return { saved: true, slideCount: slides.length }
  } finally {
    finished = true
    resourceUrls.forEach(url => clientFiles.releaseResource(url))
    exporter?.remove()
  }
}
