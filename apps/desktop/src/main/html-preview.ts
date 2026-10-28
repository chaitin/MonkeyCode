/**
 * [INPUT]: 依赖宿主确认的作用域、HTML 字节与受限资源读取器。
 * [OUTPUT]: 提供产物来源、共享预览 CSP、页面及相对资源响应和取消回收。
 * [POS]: HTML 只在专用 origin 执行，不将预览 URL 映射到控制端文件系统。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createHash, randomUUID } from 'node:crypto'
import { posix } from 'node:path'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import { deviceKey, ErrorCode } from '@monkeyai/protocol'
import { MAX_HTML_PREVIEW_BYTES, WORKSPACE_IMAGE_CSP_SOURCES } from '@monkeyai/protocol/html-artifact'

export const HTML_PREVIEW_SCHEME = 'monkeyai-preview'
export const MAX_RENDER_BYTES = 32 * 1024 * 1024
export const HTML_PREVIEW_POLICY = `sandbox allow-scripts allow-same-origin; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob: https: ${WORKSPACE_IMAGE_CSP_SOURCES}; font-src data:; media-src data: blob: https:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'`
const RESOURCE_POLICY = "sandbox allow-scripts allow-same-origin; default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; media-src 'self' data: blob: https:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'"

export type HtmlResourceLoader = (relative: string, request: Request, signal: AbortSignal) => Promise<Response>

interface Page extends WorkspaceScope {
  ownerId: number
  content: string
  prefix?: string
  resources?: HtmlResourceLoader
  abort: AbortController
}

/** 承载已读出的 HTML 与获准相对资源，不将预览 URL 映射到本机文件系统。 */
export class HtmlPreviewPages {
  private pages = new Map<string, Page>()

  create(ownerId: number, scope: WorkspaceScope, path: string, content: string, maxBytes = MAX_HTML_PREVIEW_BYTES, resources?: HtmlResourceLoader): string {
    if (typeof path !== 'string' || !path || path.length > 8192 || typeof content !== 'string' || Buffer.byteLength(content, 'utf8') > maxBytes)
      throw new Error(ErrorCode.invalidHtmlPreview)
    // 来源按账号、会话和文件隔离；刷新使用新地址，但保留该文件的 localStorage。
    const identity = scope.device ? [scope.accountId, deviceKey(scope.device), scope.sessionId, path] : [scope.accountId, scope.sessionId, path]
    const key = createHash('sha256').update(JSON.stringify(identity)).digest('hex').slice(0, 32)
    const origin = `${HTML_PREVIEW_SCHEME}://${key}`
    const version = randomUUID(), prefix = resources ? `${origin}/${version}/` : undefined
    const url = prefix ? prefix + encodeURIComponent(posix.basename(path)) : `${origin}/${version}.html`
    this.pages.set(url, { ...scope, ownerId, content, prefix, resources, abort: new AbortController() })
    return url
  }

  private key(input: string): string {
    try {
      const url = new URL(input)
      url.hash = ''
      return url.href
    } catch {
      return ''
    }
  }

  response(request: Request, accountId?: string): Response | Promise<Response> {
    const page = this.pages.get(this.key(request.url))
    const headers = {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': page?.resources ? RESOURCE_POLICY : HTML_PREVIEW_POLICY,
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    }
    if (!page) {
      const target = this.key(request.url)
      const source = [...this.pages.values()].find(value => value.prefix && target.startsWith(value.prefix) && (accountId === undefined || value.accountId === accountId))
      if (source?.resources && source.prefix && (request.method === 'GET' || request.method === 'HEAD')) {
        const path = new URL(request.url).pathname.slice(new URL(source.prefix).pathname.length)
        return source.resources(path, request, AbortSignal.any([source.abort.signal, request.signal])).catch(() => new Response('Resource unavailable', { status: 404, headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' } }))
      }
      return new Response('Preview unavailable', { status: 404, headers })
    }
    if ((accountId !== undefined && page.accountId !== accountId) || request.method !== 'GET') return new Response('Preview unavailable', { status: 404, headers })
    return new Response(page.content, { headers })
  }

  revoke(ownerId: number, url: string): void {
    const key = this.key(url)
    const page = this.pages.get(key)
    if (page?.ownerId === ownerId) { page.abort.abort(); this.pages.delete(key) }
  }

}
