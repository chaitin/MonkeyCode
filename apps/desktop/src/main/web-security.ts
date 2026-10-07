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

// 前端产物损坏时页面是一片白，控制台里只有一条 404，渲染进程什么都起不来。
// 这里区分“产物没了”和“顺带请求的东西没了”：前者必须让主进程兜底提示，后者（favicon 之类）不影响使用。
// 无扩展名的路径会回落到 index.html，它 404 就说明 index.html 不在；/assets/ 下是 vite 的构建产物。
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

export async function resolveWebResource(webDir: string, requestUrl: string): Promise<{ path: string } | { status: 400 | 403 | 404 }> {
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
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return { status: 404 }
    throw error
  }
}
