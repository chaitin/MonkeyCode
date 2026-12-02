/**
 * [INPUT]: 依赖目标页面的 document 与 location；调用方提供分页位置、长度或搜索引擎。
 * [OUTPUT]: 返回分页正文、搜索候选和明确标为站点图标的像素或地址。
 * [POS]: 内置浏览器研究入口与共享 CDP 执行器的正文读取函数；序列化后不依赖闭包。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { BrowserSearchEngine, BrowserText } from '@monkeyai/protocol/browser'

export function readPageText(offset: number, limit: number): BrowserText {
  const body = (document.body?.innerText ?? '').replace(/\s+/g, ' ')
  const text = body.slice(offset, offset + limit)
  const nextOffset = offset + text.length
  const truncated = nextOffset < body.length
  // 同一标签可重新导航，单页应用也可在不导航时替换正文。版本和切片取自同一次读取。
  let textVersion: string | undefined
  if (truncated || offset > 0) {
    let hash = 2166136261
    for (const value of [location.href, body]) for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619)
    textVersion = [performance.timeOrigin, body.length, hash >>> 0].join(':')
  }
  return { title: document.title, url: location.href, text, offset, total: body.length, truncated, ...(textVersion ? { textVersion } : {}), ...(truncated ? { nextOffset } : {}) }
}

// -- 搜索页面只提取候选内容；URL 与长度在宿主再次校验。 --
export function readSearchContent(engine: BrowserSearchEngine, limit: number, snapshot?: typeof snapshotFavicon) {
  const input = document.querySelector<HTMLInputElement | HTMLTextAreaElement>('#kw, input[name="wd"], input[name="q"], textarea[name="q"]')
  const summary = engine === 'baidu' ? Array.from(document.querySelectorAll<HTMLElement>('div,section')).find(node => {
    const text = node.innerText || ''
    return /百度AI|总结全网/.test(text) && text.length > 40 && text.length < 6000 && !Array.from(node.children).some(child => /百度AI|总结全网/.test((child as HTMLElement).innerText || '') && (child as HTMLElement).innerText.length > 40)
  }) : undefined
  const selector = engine === 'bing' ? '#b_results .b_algo h2 a' : engine === 'google' ? '#search a:has(h3)' : '#content_left h3 a'
  const hits = Array.from(document.querySelectorAll<HTMLAnchorElement>(selector)).slice(0, limit).map(link => {
    const card = link.closest('.b_algo, .result, .c-container') ?? link
    const snippet = card.querySelector('.b_caption p, .c-abstract, .c-span-last, .content-right_8Zs40')
    const direct = card.getAttribute('mu') || card.getAttribute('data-landurl') || link.getAttribute('data-landurl')
    // 只取搜索结果明确标记的站点图标，不拿封面图、广告图片代替它。
    const icon = card.querySelector<HTMLImageElement>('.b_favicon img, img.b_favicon, .XNo5Ab img, img.XNo5Ab, .c-img-source img, img.c-img-source, img[class*="source-icon"], .c-source img')
    const favicon = icon && snapshot?.(icon)
    const faviconUrl = icon?.currentSrc || icon?.src
    return { title: link.textContent || '', url: direct || link.href, snippet: snippet?.textContent || '', ...(favicon ? { favicon } : faviconUrl && /^https?:/.test(faviconUrl) && faviconUrl.length <= 4096 ? { faviconUrl } : {}) }
  })
  return { pageUrl: location.href, pageQuery: input?.value || '', summary: summary?.innerText || '', hits }
}

// 这些函数会被序列化到浏览器内执行，不引用模块作用域；只把重绘过的像素带回宿主。
export function snapshotFavicon(image: HTMLImageElement): string | undefined {
  if (!image.complete || image.naturalWidth < 2 || image.naturalHeight < 2) return
  try {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 20
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const scale = 20 / Math.max(image.naturalWidth, image.naturalHeight)
    const w = image.naturalWidth * scale, h = image.naturalHeight * scale
    ctx.drawImage(image, (20 - w) / 2, (20 - h) / 2, w, h)
    const data = canvas.toDataURL('image/png')
    return data.length <= 2600 ? data : undefined
  } catch { return undefined } // 无权读取跨域像素时不绕过浏览器限制。
}

export async function readPageFavicon(expectedURL: string, snapshot: typeof snapshotFavicon): Promise<string | undefined> {
  if (location.href !== expectedURL || !/^https?:$/.test(location.protocol) || document.contentType !== 'text/html') return
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 900)
  try {
    const candidates = Array.from(document.querySelectorAll<HTMLLinkElement>('head link[rel~="icon" i]')).map(link => link.href)
    candidates.push(new URL('/favicon.ico', location.origin).href)
    const urls = [...new Set(candidates)].filter(value => {
      try {
        const u = new URL(value)
        if (u.protocol === 'data:') return value.length < 65536 && /^data:image\/(png|x-icon|vnd[.]microsoft[.]icon);base64,/i.test(value)
        return u.origin === location.origin && !u.username && !u.password
      } catch { return false }
    })
    for (const url of urls.slice(0, 3)) {
      if (controller.signal.aborted) break
      let blobURL = ''
      try {
        const res = await fetch(url, { credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal: controller.signal })
        if (!res.ok || !res.body || Number(res.headers.get('content-length')) > 65536) { await res.body?.cancel(); continue }
        const reader = res.body.getReader(), chunks: ArrayBuffer[] = []
        let total = 0
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          total += value.byteLength
          if (total > 65536) { await reader.cancel(); break }
          chunks.push(new Uint8Array(value).buffer)
        }
        if (!total || total > 65536) continue
        blobURL = URL.createObjectURL(new Blob(chunks, {type:res.headers.get('content-type')?.split(';')[0] || 'image/x-icon'}))
        const image = new Image(); image.src = blobURL
        if (controller.signal.aborted) return
        const stopDecode = () => { image.removeAttribute('src') }
        controller.signal.addEventListener('abort', stopDecode, { once: true })
        try { await image.decode() } finally { controller.signal.removeEventListener('abort', stopDecode) }
        const data = snapshot(image)
        if (data) return data
      } catch { /* 站点图标非必需，失败不影响正文读取。 */ }
      finally { if (blobURL) URL.revokeObjectURL(blobURL) }
    }
  } finally { clearTimeout(timer) }
}
