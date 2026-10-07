// 设计产物 HTML 的纯字符串处理：界面渲染与设计能力截图共用（docs/RUNTIME-ARCHITECTURE.md 第 6 节）。
import type { SessionFilePreview } from './sessions'

type ReadAsset = (path: string) => Promise<SessionFilePreview>

const ATTRIBUTE_URL = /\b(src|poster)\s*=\s*(["'])([^"']+)\2/gi
const CSS_URL = /url\(\s*(?:(["'])(.*?)\1|([^)'"\s][^)]*?))\s*\)/gi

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

/** 将受控 Artifact 的本地图片转为 data URL，供 srcDoc 和隔离 Preview 使用。 */
export async function hydrateHtmlAssets(entryPath: string, content: string, read: ReadAsset): Promise<string> {
  const references = new Set<string>()
  content.replace(ATTRIBUTE_URL, (_match, _name, _quote, reference: string) => { references.add(reference); return _match })
  content.replace(CSS_URL, (_match, _quote, quoted: string | undefined, bare: string | undefined) => { references.add((quoted ?? bare ?? '').trim()); return _match })
  const hydrated = new Map<string, string>()
  await Promise.all([...references].map(async reference => {
    const path = artifactAsset(entryPath, reference)
    if (!path) return
    const asset = await read(path).catch(() => undefined)
    if (asset?.kind === 'image' && asset.imageUrl) hydrated.set(reference, asset.imageUrl)
  }))
  return presentPrototypeMedia(content
    .replace(ATTRIBUTE_URL, (match, name: string, quote: string, reference: string) => hydrated.has(reference) ? `${name}=${quote}${hydrated.get(reference)}${quote}` : match)
    .replace(CSS_URL, (match, quote: string | undefined, quoted: string | undefined, bare: string | undefined) => {
      const reference = (quoted ?? bare ?? '').trim(), value = hydrated.get(reference)
      return value ? `url("${value}")` : match
    }))
}

/** 预览只去掉播放器控制条，不改模板自己的播放、暂停和拖动。 */
export function presentPrototypeMedia(content: string): string {
  if (!/<video\b/i.test(content)) return content
  const rewritten = content.replace(/<video\b([^>]*)>/gi, (_match, attrs: string) => `<video${attrs.replace(/\scontrols(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?/gi, '')}>`)
  if (rewritten.includes('data-prototype-media')) return rewritten
  const patch = `<style data-prototype-media>video::-webkit-media-controls,video::-webkit-media-controls-enclosure,video::-webkit-media-controls-start-playback-button{display:none!important}</style><script data-prototype-media>(function(){function hide(video){video.removeAttribute("controls");video.controls=false}document.querySelectorAll("video").forEach(hide);new MutationObserver(function(records){records.forEach(function(record){var node=record.target;if(node&&node.tagName==="VIDEO")hide(node)})}).observe(document.documentElement,{subtree:true,attributes:true,attributeFilter:["controls"]})})()</script>`
  return /<head[\s>]/i.test(rewritten) ? rewritten.replace(/<head([^>]*)>/i, `<head$1>${patch}`) : patch + rewritten
}
