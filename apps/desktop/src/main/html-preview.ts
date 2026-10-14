import { createHash, randomUUID } from 'node:crypto'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import { ErrorCode } from '@monkeyai/protocol'
import { MAX_HTML_PREVIEW_BYTES, WORKSPACE_IMAGE_CSP_SOURCES } from '@monkeyai/protocol/html-artifact'

export const HTML_PREVIEW_SCHEME = 'monkeyai-preview'
export const MAX_RENDER_BYTES = 32 * 1024 * 1024
const POLICY = `sandbox allow-scripts allow-same-origin; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob: https: ${WORKSPACE_IMAGE_CSP_SOURCES}; font-src data:; media-src data: blob: https:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'`

interface Page extends WorkspaceScope {
  ownerId: number
  content: string
}

/** 只承载运行时已读出的 HTML，不将预览 URL 映射到本机文件系统。 */
export class HtmlPreviewPages {
  private pages = new Map<string, Page>()

  create(ownerId: number, scope: WorkspaceScope, path: string, content: string, maxBytes = MAX_HTML_PREVIEW_BYTES): string {
    if (typeof path !== 'string' || !path || path.length > 8192 || typeof content !== 'string' || Buffer.byteLength(content, 'utf8') > maxBytes)
      throw new Error(ErrorCode.invalidHtmlPreview)
    // 来源按账号、会话和文件隔离；刷新使用新地址，但保留该文件的 localStorage。
    const key = createHash('sha256').update(JSON.stringify([scope.accountId, scope.sessionId, path])).digest('hex').slice(0, 32)
    const origin = `${HTML_PREVIEW_SCHEME}://${key}`
    const url = `${origin}/${randomUUID()}.html`
    this.pages.set(url, { ...scope, ownerId, content })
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

  response(request: Request, accountId?: string): Response {
    const page = this.pages.get(this.key(request.url))
    const headers = {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': POLICY,
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    }
    if (!page || (accountId !== undefined && page.accountId !== accountId) || request.method !== 'GET') return new Response('Preview unavailable', { status: 404, headers })
    return new Response(page.content, { headers })
  }

  revoke(ownerId: number, url: string): void {
    const key = this.key(url)
    if (this.pages.get(key)?.ownerId === ownerId) this.pages.delete(key)
  }

}
