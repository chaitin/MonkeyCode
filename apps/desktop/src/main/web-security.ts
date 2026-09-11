import { realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

export const WEB_SCHEME = 'app'
export const WEB_HOST = 'monkeyai'
export const WEB_URL = `${WEB_SCHEME}://${WEB_HOST}/`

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
