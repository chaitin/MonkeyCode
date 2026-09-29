import type { SessionFilePreview } from '@monkeyai/protocol'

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

const PASS_THROUGH_POLICY = "default-src 'none'; img-src data: blob: https:; media-src data: blob: https:; style-src 'unsafe-inline'; font-src 'self' data:;"
const PRESENTATION_POLICY = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob: https:; font-src 'self' data: https:; media-src data: blob: https:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'"
/** 画布容器收不到指针。模板会把人物视频停在第一帧等鼠标拖动，这里改走无悬停播放。 */
const PRESENTATION_SHIM = `<script data-canvas-presentation>(function(){var native=window.matchMedia.bind(window);var reduce=false;try{reduce=native('(prefers-reduced-motion: reduce)').matches}catch(e){}window.matchMedia=function(query){var text=String(query);if(/hover|pointer/i.test(text)){var matches=/hover:\\s*none|pointer:\\s*coarse/i.test(text)&&!/hover:\\s*hover|pointer:\\s*fine/i.test(text);return{matches:matches,media:text,onchange:null,addListener:function(){},removeListener:function(){},addEventListener:function(){},removeEventListener:function(){},dispatchEvent:function(){return false}}}return native(text)};if(reduce)return;function arm(video){if(!video||video.dataset.canvasArmed)return;video.dataset.canvasArmed='1';video.muted=true;video.defaultMuted=true;var starting=false;function play(){if(starting||!video.paused)return;starting=true;var pending=video.play&&video.play();var done=function(){starting=false};if(pending&&pending.then)pending.then(done,done);else done()}video.addEventListener('loadeddata',play);video.addEventListener('pause',play);play()}function scan(){document.querySelectorAll('video').forEach(arm)}if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',scan);else scan();new MutationObserver(scan).observe(document.documentElement,{childList:true,subtree:true})})()</script>`

function injectHead(content: string, injection: string): string {
  return /<head[\s>]/i.test(content) ? content.replace(/<head([^>]*)>/i, `<head$1>${injection}`) : injection + content
}

/** 穿透文字层保持无脚本透明底。完整网页容器要能跑模板自己的内联脚本和视频。 */
export function canvasFrameDocument(content: string, passThrough = false): string {
  if (passThrough) return injectHead(content, `<meta http-equiv="Content-Security-Policy" content="${PASS_THROUGH_POLICY}"><style data-canvas-layer-reset>html,body{background:transparent!important}</style>`)
  return injectHead(content, `<meta http-equiv="Content-Security-Policy" content="${PRESENTATION_POLICY}">${PRESENTATION_SHIM}`)
}

/** 预览只去掉播放器控制条，不改模板自己的播放、暂停和拖动。 */
export function presentPrototypeMedia(content: string): string {
  if (!/<video\b/i.test(content)) return content
  const rewritten = content.replace(/<video\b([^>]*)>/gi, (_match, attrs: string) => `<video${attrs.replace(/\scontrols(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?/gi, '')}>`)
  if (rewritten.includes('data-prototype-media')) return rewritten
  const patch = `<style data-prototype-media>video::-webkit-media-controls,video::-webkit-media-controls-enclosure,video::-webkit-media-controls-start-playback-button{display:none!important}</style><script data-prototype-media>(function(){function hide(video){video.removeAttribute("controls");video.controls=false}document.querySelectorAll("video").forEach(hide);new MutationObserver(function(records){records.forEach(function(record){var node=record.target;if(node&&node.tagName==="VIDEO")hide(node)})}).observe(document.documentElement,{subtree:true,attributes:true,attributeFilter:["controls"]})})()</script>`
  return /<head[\s>]/i.test(rewritten) ? rewritten.replace(/<head([^>]*)>/i, `<head$1>${patch}`) : patch + rewritten
}
