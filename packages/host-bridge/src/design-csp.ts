/**
 * [INPUT]: 依赖 URL。
 * [OUTPUT]: 生成 web 内容的响应头 CSP，可把设计资源 origin 动态加入 img/media/connect。
 * [POS]: 宿主与测试共用的 CSP 组装；页面 meta CSP 已删除，避免两套策略取交集。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

/** 设计资源来源 origin；只保留 http/https。 */
export function designMediaCsp(origins: readonly string[]): string {
  const extra = new Set<string>()
  for (const value of origins) {
    try {
      const url = new URL(value)
      if ((url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password) extra.add(url.origin)
    } catch {
      // 非法 origin 直接忽略
    }
  }
  const base: Record<string, string[]> = {
    'default-src': ["'self'"],
    'script-src': ["'self'"],
    'style-src': ["'self'", "'unsafe-inline'", 'https://cdn.hailuoai.com'],
    'font-src': ["'self'", 'data:', 'https://cdn.hailuoai.com'],
    'img-src': ["'self'", 'data:', 'blob:', 'http://localhost:*', 'http://127.0.0.1:*', 'https://cdn.hailuoai.com', 'https://storage.baizhi.cloud'],
    'media-src': ["'self'", 'blob:', 'http://localhost:*', 'http://127.0.0.1:*', 'https://storage.baizhi.cloud'],
    'connect-src': ["'self'", 'blob:', 'http://localhost:*', 'http://127.0.0.1:*', 'ws://localhost:*', 'ws://127.0.0.1:*', 'https://cdn.hailuoai.com'],
  }
  return Object.entries(base).map(([directive, sources]) => {
    const dynamic = directive === 'img-src' || directive === 'media-src' || directive === 'connect-src' ? [...extra] : []
    return `${directive} ${[...sources, ...dynamic].join(' ')}`
  }).join('; ')
}
