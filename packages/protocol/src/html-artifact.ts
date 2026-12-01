/**
 * [INPUT]: 读取 HTML 源码、文件预览和受保护的图片链接，使用 parse5 定位引用。
 * [OUTPUT]: 提供字节预算、图片资源转换、媒体展示适配、知识库单文件 HTML 的资源策略及引用错误。 知识库策略禁止正文设置基准地址，内嵌脚本需显式授权。
 * [POS]: 桌面预览和设计执行端截图共用同一份文档转换。界面按当前语言展示错误。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { parse, type DefaultTreeAdapterTypes } from 'parse5'
import type { SessionFilePreview } from './sessions'

export const MAX_HTML_PREVIEW_BYTES = 2 * 1024 * 1024
/** 静态阅读禁用脚本；只有显式选择运行时允许文件内嵌脚本。 */
export function knowledgeHtmlPolicy(runScripts = false): string {
  return `default-src 'none'; script-src ${runScripts ? "'unsafe-inline'" : "'none'"}; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; worker-src 'none'; form-action 'none'; base-uri 'none'`
}
// 为响应式、幻灯片适配及媒体呈现脚本预留预算；原始 HTML 与内联图片资源必须分离。
export const HTML_PREVIEW_RESERVE_BYTES = 16 * 1024
export const MAX_HTML_ARTIFACT_BYTES = MAX_HTML_PREVIEW_BYTES - HTML_PREVIEW_RESERVE_BYTES
export const HTML_ARTIFACT_SIZE_HINT = `index.html 的 UTF-8 大小不能超过 ${MAX_HTML_ARTIFACT_BYTES} 字节（2 MiB 发布上限预留 16 KiB 预览脚本预算）。图片请用 canvas_add_artifact_asset 导入并引用相对路径，不要内联 Base64；超限时精简 HTML 或拆成独立页面后重新提交。`

// 仅放行带签名授权的文件端点，不开放任意本机 HTTP 接口。
export const WORKSPACE_IMAGE_CSP_SOURCES = 'http://127.0.0.1:*/files/ http://localhost:*/files/'

type ReadAsset = (path: string) => Promise<SessionFilePreview>
type LinkAsset = (path: string) => Promise<string>

export class HtmlArtifactImageError extends Error {
  readonly kind: 'read' | 'linkRequest' | 'link' | 'unavailable'
  readonly path: string
  readonly reason?: SessionFilePreview['reason']

  constructor(kind: HtmlArtifactImageError['kind'], path: string, reason?: SessionFilePreview['reason'], cause?: unknown) {
    const label = kind === 'unavailable' ? `图片资源不可用（${reason ?? 'unavailable'}）` : kind === 'link' ? '图片资源链接无效' : '图片资源读取失败'
    super(kind === 'linkRequest' && cause instanceof Error ? cause.message : `${label}：${path}`, { cause })
    this.kind = kind
    this.path = path
    this.reason = reason
  }
}

// CSS 字符串与注释先作为完整 token 消费，避免把 content:"url(...)" 当成资源。
const CSS_TOKEN = /\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\burl\(\s*(?:(["'])(.*?)\1|([^)'"\s][^)]*?))\s*\)/gi

type AssetSegment = { start: number; end: number; value: string; attribute?: string; css: boolean }

function htmlAssetSegments(content: string): AssetSegment[] {
  const segments: AssetSegment[] = []
  const pending: DefaultTreeAdapterTypes.Node[] = [parse(content, { sourceCodeLocationInfo: true })]
  while (pending.length) {
    const node = pending.pop()!
    if (!('childNodes' in node)) continue
    pending.push(...node.childNodes)
    if ('content' in node) pending.push((node as DefaultTreeAdapterTypes.Template).content)
    if (!('tagName' in node)) continue
    for (const attribute of node.attrs) {
      const css = attribute.name === 'style'
      const source = attribute.name === 'src' && (node.tagName === 'img' || node.tagName === 'source' || (node.tagName === 'input' && node.attrs.some(attr => attr.name === 'type' && attr.value.toLowerCase() === 'image')))
      const poster = attribute.name === 'poster' && node.tagName === 'video'
      const location = node.sourceCodeLocation?.attrs?.[attribute.name]
      if (location && (css || source || poster)) segments.push({ start: location.startOffset, end: location.endOffset, value: attribute.value, attribute: attribute.name, css })
    }
    if (node.tagName === 'style') for (const child of node.childNodes) {
      const location = child.sourceCodeLocation
      if (child.nodeName === '#text' && location) segments.push({ start: location.startOffset, end: location.endOffset, value: content.slice(location.startOffset, location.endOffset), css: true })
    }
  }
  return segments.sort((a, b) => a.start - b.start)
}

function mapCssAssets(content: string, resolve: (reference: string) => string | undefined): string {
  return content.replace(CSS_TOKEN, (token, _quote: string | undefined, quoted: string | undefined, bare: string | undefined) => {
    if (quoted === undefined && bare === undefined) return token
    const value = resolve((quoted ?? bare ?? '').trim())
    return value === undefined ? token : `url("${value}")`
  })
}

function attributeValue(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
}

function artifactAsset(entryPath: string, reference: string): string | undefined {
  if (!reference || reference.startsWith('#') || reference.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(reference) || reference.startsWith('//')) return undefined
  try {
    const normalizedEntry = entryPath.replace(/^\/+/, '')
    const root = normalizedEntry.slice(0, normalizedEntry.lastIndexOf('/') + 1)
    const resolved = decodeURIComponent(new URL(reference, `https://artifact.invalid/${normalizedEntry}`).pathname.slice(1))
    return resolved.startsWith(root) ? resolved : undefined
  } catch {
    return undefined
  }
}

/** 将受控 Artifact 的本地图片转为 data URL；大图可回退到受保护文件链接，缺失资源明确失败。 */
export async function hydrateHtmlAssets(entryPath: string, content: string, read: ReadAsset, link?: LinkAsset): Promise<string> {
  const segments = htmlAssetSegments(content)
  const references = new Set<string>()
  const collect = (reference: string) => { references.add(reference); return undefined }
  for (const segment of segments) {
    if (segment.css) mapCssAssets(segment.value, collect)
    else collect(segment.value)
  }
  const hydrated = new Map<string, string>()
  await Promise.all([...references].map(async reference => {
    const path = artifactAsset(entryPath, reference)
    if (!path) return
    const isImage = /\.(?:png|jpe?g|gif|webp|svg|avif|bmp|ico)$/i.test(path)
    const asset = await read(path).catch(error => {
      if (isImage) throw new HtmlArtifactImageError('read', path, undefined, error)
      return undefined
    })
    if (asset?.kind === 'image' && asset.imageUrl) hydrated.set(reference, asset.imageUrl)
    else if (isImage && asset?.kind === 'unavailable' && asset.reason === 'too_large' && link) {
      const address = await link(path).catch(error => { throw new HtmlArtifactImageError('linkRequest', path, undefined, error) })
      let url: URL
      try { url = new URL(address) } catch (error) { throw new HtmlArtifactImageError('link', path, undefined, error) }
      if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname) || !url.pathname.startsWith('/files/') || url.username || url.password) throw new HtmlArtifactImageError('link', path)
      hydrated.set(reference, url.href)
    } else if (isImage) throw new HtmlArtifactImageError('unavailable', path, asset?.reason)
  }))
  const output: string[] = []
  let cursor = 0
  for (const segment of segments) {
    const value = segment.css ? mapCssAssets(segment.value, reference => hydrated.get(reference)) : hydrated.get(segment.value)
    if (value === undefined || value === segment.value || segment.start < cursor) continue
    output.push(content.slice(cursor, segment.start), segment.attribute ? `${segment.attribute}="${attributeValue(value)}"` : value)
    cursor = segment.end
  }
  output.push(content.slice(cursor))
  return presentPrototypeMedia(output.join(''))
}

/** 预览只去掉播放器控制条，不改模板自己的播放、暂停和拖动。 */
export function presentPrototypeMedia(content: string): string {
  if (!/<video\b/i.test(content)) return content
  const rewritten = content.replace(/<video\b([^>]*)>/gi, (_match, attrs: string) => `<video${attrs.replace(/\scontrols(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?/gi, '')}>`)
  if (rewritten.includes('data-prototype-media')) return rewritten
  const patch = `<style data-prototype-media>video::-webkit-media-controls,video::-webkit-media-controls-enclosure,video::-webkit-media-controls-start-playback-button{display:none!important}</style><script data-prototype-media>(function(){function hide(video){video.removeAttribute("controls");video.controls=false}document.querySelectorAll("video").forEach(hide);new MutationObserver(function(records){records.forEach(function(record){var node=record.target;if(node&&node.tagName==="VIDEO")hide(node)})}).observe(document.documentElement,{subtree:true,attributes:true,attributeFilter:["controls"]})})()</script>`
  return /<head[\s>]/i.test(rewritten) ? rewritten.replace(/<head([^>]*)>/i, `<head$1>${patch}`) : patch + rewritten
}
