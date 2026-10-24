/**
 * [INPUT]: 依赖 URL 与协议里的内置云端 base 常量。
 * [OUTPUT]: 生成 web 内容的响应头 CSP，静态放行内置 hub 与匿名公开目录，并可按服务端配置追加设计资源 origin。
 * [POS]: 宿主与测试共用的 CSP 组装；页面 meta CSP 已删除，避免两套策略取交集。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { DEFAULT_DESIGN_OHMYINSPIRE_BASE_URL, DEFAULT_DESIGN_RESPUB_BASE_URL } from '@monkeyai/protocol'

/** 内置 hub 不依赖 config，因此它的 origin 必须静态放行，预览图才不会被 CSP 拦掉。 */
const DEFAULT_DESIGN_ORIGIN = new URL(DEFAULT_DESIGN_RESPUB_BASE_URL).origin
/** 匿名公开目录的模板预览挂在站点根上，同样不经过 config。 */
const ANONYMOUS_DESIGN_ORIGIN = new URL(DEFAULT_DESIGN_OHMYINSPIRE_BASE_URL).origin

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
    'img-src': ["'self'", 'data:', 'blob:', 'http://localhost:*', 'http://127.0.0.1:*', 'https://cdn.hailuoai.com', 'https://storage.baizhi.cloud', DEFAULT_DESIGN_ORIGIN, ANONYMOUS_DESIGN_ORIGIN],
    'media-src': ["'self'", 'blob:', 'http://localhost:*', 'http://127.0.0.1:*', 'https://storage.baizhi.cloud', DEFAULT_DESIGN_ORIGIN, ANONYMOUS_DESIGN_ORIGIN],
    'connect-src': ["'self'", 'blob:', 'http://localhost:*', 'http://127.0.0.1:*', 'ws://localhost:*', 'ws://127.0.0.1:*', 'https://cdn.hailuoai.com', DEFAULT_DESIGN_ORIGIN],
  }
  return Object.entries(base).map(([directive, sources]) => {
    // 服务端 config 可能返回同一个 hub base：静态已放行的 origin 不重复写入。
    const dynamic = directive === 'img-src' || directive === 'media-src' || directive === 'connect-src'
      ? [...extra].filter(origin => !sources.includes(origin))
      : []
    return `${directive} ${[...sources, ...dynamic].join(' ')}`
  }).join('; ')
}
