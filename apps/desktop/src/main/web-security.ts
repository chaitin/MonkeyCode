/**
 * [INPUT]: 依赖 Node 文件真实路径与 URL 解析，接收界面资源目录和请求地址。
 * [OUTPUT]: 导出界面协议、导航校验及资源解析；缺失结果保留文件错误供宿主诊断。
 * [POS]: 主进程的界面资源访问边界；供协议入口解析文件并阻止越界读取。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

export const WEB_SCHEME = 'app'
export const WEB_HOST = 'monkeyai'
export const WEB_URL = `${WEB_SCHEME}://${WEB_HOST}/`

/** 页面的来源，运行时的本机 HTTP 面只放行它。Node 的 URL 对非特殊协议的 origin 给出 'null'，打包后的来源只能按约定拼 */
export function webOrigin(devUrl?: string): string {
  return devUrl ? new URL(devUrl).origin : `${WEB_SCHEME}://${WEB_HOST}`
}

function isAppUrl(url: URL): boolean {
  return url.protocol === `${WEB_SCHEME}:` && url.hostname.toLowerCase() === WEB_HOST && !url.port && !url.username && !url.password
}

export function isTrustedNavigation(target: string, devUrl?: string): boolean {
  try {
    const url = new URL(target)
    if (url.username || url.password) return false
    if (!devUrl) return isAppUrl(url)
    const expected = new URL(devUrl)
    return ['http:', 'https:'].includes(expected.protocol) && url.protocol === expected.protocol && !expected.username && !expected.password && url.origin === expected.origin
  } catch {
    return false
  }
}

// --- 关键资源：首页、SPA 入口和构建产物不可读时需要恢复；favicon 缺失不触发提示 ---
// 无扩展名的路径回落到 index.html；/assets/ 下是 Vite 的构建产物。
export function isWebPayloadMissing(requestUrl: string): boolean {
  try {
    const url = new URL(requestUrl)
    if (!isAppUrl(url)) return false
    const pathname = decodeURIComponent(url.pathname)
    return !/\.[a-z0-9]+$/i.test(pathname) || pathname === '/index.html' || pathname.startsWith('/assets/')
  } catch {
    return false
  }
}

function inside(root: string, path: string): boolean {
  const result = relative(root, path)
  return result !== '..' && !result.startsWith(`..${sep}`) && !isAbsolute(result)
}

export type WebResource = { path: string } | { status: 400 | 403 } | { status: 404; error: NodeJS.ErrnoException }

export async function resolveWebResource(webDir: string, requestUrl: string): Promise<WebResource> {
  let pathname: string
  try {
    const url = new URL(requestUrl)
    if (!isAppUrl(url)) return { status: 403 }
    pathname = decodeURIComponent(url.pathname)
  } catch {
    return { status: 400 }
  }
  if (pathname.includes('\\') || pathname.includes('\0')) return { status: 400 }
  try {
    const root = await realpath(webDir)
    const requested = resolve(root, `.${pathname}`)
    if (!inside(root, requested)) return { status: 403 }
    const file = pathname === '/' || !/\.[a-z0-9]+$/i.test(pathname) ? join(root, 'index.html') : requested
    const actual = await realpath(file)
    return inside(root, actual) ? { path: actual } : { status: 403 }
  } catch (error) {
    const failure = error as NodeJS.ErrnoException
    if (['ENOENT', 'ENOTDIR'].includes(failure.code ?? '')) return { status: 404, error: failure }
    throw error
  }
}
