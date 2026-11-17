/**
 * [INPUT]: 依赖 Node Buffer 与图片、设计进程的纯数据消息。
 * [OUTPUT]: 提供 encodeNativeMessage、decodeNativeMessage，保留字节类型和 undefined。
 * [POS]: Electron 与独立 Node 的 JSON 传输边界；不使用版本相关的 V8 序列化。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { isUint8Array } from 'node:util/types'

type WireValue = null | boolean | number | string
  | ['undefined'] | ['buffer' | 'bytes', string]
  | ['array', WireValue[]] | ['object', [string, WireValue][]]

// ---- 所有容器都有类型标签，业务对象与字节标记不会混淆 ----
export function encodeNativeMessage(value: unknown): WireValue {
  if (value === undefined) return ['undefined']
  if (value === null || typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string') return value
  if (isUint8Array(value)) return [Buffer.isBuffer(value) ? 'buffer' : 'bytes', Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64')]
  if (Array.isArray(value)) return ['array', value.map(encodeNativeMessage)]
  if (typeof value === 'object') return ['object', Object.entries(value).map(([key, child]) => [key, encodeNativeMessage(child)])]
  throw new Error('native_worker_message_invalid')
}

export function decodeNativeMessage(value: unknown): unknown {
  if (value === null || typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string') return value
  if (Array.isArray(value)) {
    const [type, data] = value as [unknown, unknown]
    if (type === 'undefined' && value.length === 1) return undefined
    if (value.length === 2) {
      if ((type === 'buffer' || type === 'bytes') && typeof data === 'string') {
        const bytes = Buffer.from(data, 'base64')
        return type === 'buffer' ? bytes : new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      }
      if (type === 'array' && Array.isArray(data)) return data.map(decodeNativeMessage)
      if (type === 'object' && Array.isArray(data) && data.every(entry => Array.isArray(entry) && entry.length === 2 && typeof entry[0] === 'string')) {
        // fromEntries 创建自有属性，__proto__ 也只会成为数据。
        return Object.fromEntries((data as [string, unknown][]).map(([key, child]) => [key, decodeNativeMessage(child)]))
      }
    }
  }
  throw new Error('native_worker_message_invalid')
}
