/**
 * [INPUT]: 依赖目标页面的 document 与 location；调用方提供分页位置、长度或搜索引擎。
 * [OUTPUT]: 导出 readPageText，返回分页正文；readSearchContent 提取搜索候选。
 * [POS]: 内置浏览器研究入口与共享 CDP 执行器的正文读取函数；序列化后不依赖闭包。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { BrowserSearchEngine, BrowserText } from '@monkeyai/protocol/browser'

export function readPageText(offset: number, limit: number): BrowserText {
  const body = (document.body?.innerText ?? '').replace(/\s+/g, ' ')
  const text = body.slice(offset, offset + limit)
  const nextOffset = offset + text.length
  const truncated = nextOffset < body.length
  return { title: document.title, url: location.href, text, offset, total: body.length, truncated, ...(truncated ? { nextOffset } : {}) }
}

// -- 搜索页面只提取候选内容；URL 与长度在宿主再次校验。 --
export function readSearchContent(engine: BrowserSearchEngine, limit: number) {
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
    return { title: link.textContent || '', url: direct || link.href, snippet: snippet?.textContent || '' }
  })
  return { pageUrl: location.href, pageQuery: input?.value || '', summary: summary?.innerText || '', hits }
}
