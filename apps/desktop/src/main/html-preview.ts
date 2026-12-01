/**
 * [INPUT]: 依赖宿主确认的作用域、HTML 字节与受限资源读取器。
 * [OUTPUT]: 提供产物来源、预览 CSP、资源响应和知识库 HTML 的 32 MiB 预览上限。知识库正文每次打开使用独立来源与内嵌资源策略。 静态与交互页面分别使用禁脚本或仅允许内嵌脚本的响应头。
 * [POS]: HTML 只在专用 origin 执行，不将预览 URL 映射到控制端文件系统。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createHash, randomUUID } from 'node:crypto'
import { posix } from 'node:path'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import { deviceKey, ErrorCode } from '@monkeyai/protocol'
import { knowledgeHtmlPolicy, MAX_HTML_PREVIEW_BYTES, WORKSPACE_IMAGE_CSP_SOURCES } from '@monkeyai/protocol/html-artifact'

export const HTML_PREVIEW_SCHEME = 'monkeyai-preview'
export const MAX_KNOWLEDGE_HTML_BYTES = 32 * 1024 * 1024
export const MAX_RENDER_BYTES = 32 * 1024 * 1024
export const HTML_PREVIEW_POLICY = `sandbox allow-scripts allow-same-origin; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob: https: ${WORKSPACE_IMAGE_CSP_SOURCES}; font-src data:; media-src data: blob: https:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'`
const RESOURCE_POLICY = "sandbox allow-scripts allow-same-origin; default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; media-src 'self' data: blob: https:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'"

export type HtmlResourceLoader = (relative: string, request: Request, signal: AbortSignal) => Promise<Response>

export type HtmlPreviewScope = WorkspaceScope | { accountId: string; sessionId?: never; device?: never; runScripts?: boolean }

type Page = HtmlPreviewScope & {
  ownerId: number
  content: string
  prefix?: string
  resources?: HtmlResourceLoader
  abort: AbortController
}

/** 承载已读出的 HTML 与获准相对资源，不将预览 URL 映射到本机文件系统。 */
export class HtmlPreviewPages {
  private pages = new Map<string, Page>()

  create(ownerId: number, scope: HtmlPreviewScope, path: string, content: string, maxBytes = scope.sessionId === undefined ? MAX_KNOWLEDGE_HTML_BYTES : MAX_HTML_PREVIEW_BYTES, resources?: HtmlResourceLoader): string {
    if (scope.sessionId === undefined && resources) throw new Error(ErrorCode.invalidHtmlPreview)
    if (typeof path !== 'string' || !path || path.length > 8192 || typeof content !== 'string' || Buffer.byteLength(content, 'utf8') > maxBytes)
      throw new Error(ErrorCode.invalidHtmlPreview)
    // 会话文件刷新时保留来源。知识库页面每次分配新来源。
    const identity = scope.device ? [scope.accountId, deviceKey(scope.device), scope.sessionId, path] : [scope.accountId, scope.sessionId, path]
    const key = scope.sessionId === undefined ? randomUUID() : createHash('sha256').update(JSON.stringify(identity)).digest('hex').slice(0, 32)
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

  response(request: Request, accountId?: string, knowledge = false): Response | Promise<Response> {
    const page = this.pages.get(this.key(request.url))
    const headers = {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': page && page.sessionId === undefined ? `sandbox${page.runScripts === true ? ' allow-scripts' : ''}; ${knowledgeHtmlPolicy(page.runScripts === true)}` : page?.resources ? RESOURCE_POLICY : HTML_PREVIEW_POLICY,
      'Cache-Control': 'no-store',
      ...(knowledge ? { 'X-DNS-Prefetch-Control': 'off' } : {}),
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    }
    if (!page) {
      const target = this.key(request.url)
      if (knowledge) return new Response('Preview unavailable', { status: 404, headers })
      const source = [...this.pages.values()].find(value => value.prefix && target.startsWith(value.prefix) && (accountId === undefined || value.accountId === accountId))
      if (source?.resources && source.prefix && (request.method === 'GET' || request.method === 'HEAD')) {
        const path = new URL(request.url).pathname.slice(new URL(source.prefix).pathname.length)
        return source.resources(path, request, AbortSignal.any([source.abort.signal, request.signal])).catch(() => new Response('Resource unavailable', { status: 404, headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' } }))
      }
      return new Response('Preview unavailable', { status: 404, headers })
    }
    if ((page.sessionId === undefined) !== knowledge || (accountId !== undefined && page.accountId !== accountId) || request.method !== 'GET') return new Response('Preview unavailable', { status: 404, headers })
    return new Response(page.content, { headers })
  }

  revoke(ownerId: number, url: string): void {
    const key = this.key(url)
    const page = this.pages.get(key)
    if (page?.ownerId === ownerId) { page.abort.abort(); this.pages.delete(key) }
  }

}
