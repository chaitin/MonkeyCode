/**
 * [INPUT]: 依赖 Electron 22 stream 协议、共享 Request/Response 处理器与 Web 流转换。
 * [OUTPUT]: 转接旧版协议请求体和业务响应；HTTP 开发入口使用协议拦截。
 * [POS]: 本地界面与 HTML 预览共用的协议边界；传输结束或取消时中止业务信号。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { Protocol } from 'electron'
import { Readable } from 'node:stream'
import { createReadStream } from 'node:fs'
import type { ProtocolHandler } from '../../../desktop/src/platform'
import { readableFromWeb, readableToWeb } from '../compat/streams'

export function registerProtocol(protocol: Protocol, scheme: string, handler: ProtocolHandler): void {
  const register = ['http', 'https'].includes(scheme) ? protocol.interceptStreamProtocol.bind(protocol) : protocol.registerStreamProtocol.bind(protocol)
  register(scheme, (request, callback) => {
    const controller = new AbortController()
    void Promise.resolve().then(() => {
      const upload = request.uploadData
      const body = upload?.length ? readableToWeb(Readable.from((async function* () {
        for (const part of upload) {
          if (part.bytes) yield part.bytes
          else if (part.file) yield* createReadStream(part.file, { signal: controller.signal })
          else throw new Error('Unsupported protocol upload data')
        }
      })())) as unknown as ReadableStream<Uint8Array> : undefined
      const options = { method: request.method, headers: request.headers, signal: controller.signal, ...(body ? { body, duplex: 'half' } : {}) }
      return handler(new Request(request.url, options))
    }).then(response => {
      const stream = response.body ? readableFromWeb(response.body as never) : Readable.from([])
      stream.once('close', () => controller.abort())
      stream.once('error', () => { controller.abort(); stream.destroy() })
      callback({ statusCode: response.status, headers: Object.fromEntries(response.headers.entries()), data: stream })
    }).catch(() => callback({ statusCode: 500, headers: { 'Cache-Control': 'no-store' }, data: Readable.from([]) }))
  })
}
