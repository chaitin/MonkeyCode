/**
 * [INPUT]: 已获准媒体引用、逐次鉴权的资源读取器与共享错误码。
 * [OUTPUT]: 随机能力地址的回环流式代理；转发单段 Range，释放时中止在途读取。
 * [POS]: 远程图片、音频和视频到 Chromium 的边界；不向 renderer 暴露设备 ticket。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { ErrorCode } from '@monkeyai/protocol'

type Load = (request: Request, signal: AbortSignal) => Promise<Response>
export class MediaProxy {
  private server?: Server
  private starting?: Promise<number>
  private entries = new Map<string, { load: Load; abort: AbortController }>()
  private closed = false
  private listen(): Promise<number> {
    return this.starting ??= new Promise((resolve, reject) => {
      const server = this.server = createServer((request, response) => {
        const handle = async () => {
          const abort = new AbortController()
          response.on('close', () => abort.abort())
          const port = (server.address() as { port: number }).port
          // 不接受 DNS 别名、转发主机或任意目标 URL。
          const entry = request.headers.host === `127.0.0.1:${port}` ? this.entries.get(request.url ?? '') : undefined
          if (!entry || !['GET', 'HEAD'].includes(request.method ?? '')) { response.writeHead(404).end(); return }
          try {
            const headers = new Headers()
            const range = request.headers.range
            if (range) headers.set('Range', range)
            const result = await entry.load(new Request(`http://127.0.0.1:${port}${request.url}`, { method: request.method, headers }), AbortSignal.any([abort.signal, entry.abort.signal]))
            const output = Object.fromEntries(result.headers)
            response.writeHead(result.status, { ...output, 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'ETag, Content-Range, Accept-Ranges', 'Cache-Control': 'no-store' })
            if (request.method === 'HEAD' || !result.body) { await result.body?.cancel(); response.end(); return }
            const reader = result.body.getReader()
            await pipeline(Readable.from((async function* () {
              try { for (;;) { const next = await reader.read(); if (next.done) return; yield next.value } }
              finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
            })()), response)
          } catch (error) {
            const code = error instanceof Error ? error.message : ''
            const status = code === ErrorCode.fileUnavailable ? 404 : code === ErrorCode.previewTooLarge ? 413 : code === ErrorCode.fileAccessDenied ? 403 : 502
            if (!response.headersSent) response.writeHead(status, { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }).end()
            else response.destroy()
          }
        }
        void handle().catch(() => response.destroy())
      })
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port))
      server.unref()
    })
  }
  async create(load: Load): Promise<string> {
    if (this.closed || this.entries.size >= 64) throw new Error(ErrorCode.fileTransferBusy)
    const path = `/files/${randomBytes(32).toString('hex')}/media`
    const entry = { load, abort: new AbortController() }
    this.entries.set(path, entry)
    try {
      const port = await this.listen()
      if (this.closed) throw new Error(ErrorCode.deviceTargetChanged)
      return `http://127.0.0.1:${port}${path}`
    } catch (error) { this.entries.delete(path); throw error }
  }
  release(url: string) {
    let target: URL
    try { target = new URL(url) } catch { return }
    const port = (this.server?.address() as { port: number } | null)?.port
    if (target.origin !== `http://127.0.0.1:${port}`) return
    const entry = this.entries.get(target.pathname)
    entry?.abort.abort(); this.entries.delete(target.pathname)
  }
  close() {
    this.closed = true
    for (const entry of this.entries.values()) entry.abort.abort()
    this.entries.clear(); this.server?.close(); this.server?.closeAllConnections?.()
  }
}
