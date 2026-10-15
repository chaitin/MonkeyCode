/**
 * [INPUT]: 依赖 Electron 22 stream 协议、共享 Request/Response 处理器与 Web 流转换。
 * [OUTPUT]: 将业务响应的状态、头部和字节交给旧版协议回调。
 * [POS]: 本地界面与 HTML 预览共用的协议边界；传输结束或取消时中止业务信号。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { Protocol } from 'electron'
import { Readable } from 'node:stream'
import type { ProtocolHandler } from '../../../desktop/src/platform'
import { readableFromWeb } from '../compat/streams'

export function registerProtocol(protocol: Protocol, scheme: string, handler: ProtocolHandler): void {
  protocol.registerStreamProtocol(scheme, (request, callback) => {
    const controller = new AbortController()
    void Promise.resolve().then(() => handler(new Request(request.url, { method: request.method, headers: request.headers, signal: controller.signal }))).then(response => {
      const stream = response.body ? readableFromWeb(response.body as never) : Readable.from([])
      stream.once('close', () => controller.abort())
      stream.once('error', () => { controller.abort(); stream.destroy() })
      callback({ statusCode: response.status, headers: Object.fromEntries(response.headers.entries()), data: stream })
    }).catch(() => callback({ statusCode: 500, headers: { 'Cache-Control': 'no-store' }, data: Readable.from([]) }))
  })
}
