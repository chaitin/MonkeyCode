/**
 * [INPUT]: 依赖带解压层数补丁的 Undici 5、Node Web Streams、V8 与取消信号适配。
 * [OUTPUT]: 在业务求值前补齐 Node 16 缺失的 Web API 和流转换。
 * [POS]: Win7 主进程首个副作用依赖；WebSocket 另由平台注入，不写全局。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import './http'
import { fetch, Headers, Request, Response, FormData, File } from 'undici'
import { Blob } from 'node:buffer'
import { webcrypto } from 'node:crypto'
import { Readable } from 'node:stream'
import * as streams from 'node:stream/web'
import { deserialize, serialize } from 'node:v8'
import { anySignal } from './abort'
import { readableFromWeb, readableToWeb } from './streams'

const globals: Record<string, unknown> = {
  fetch, Headers, Request, Response, FormData, Blob, File, crypto: webcrypto,
  ReadableStream: streams.ReadableStream,
  WritableStream: streams.WritableStream,
  TransformStream: streams.TransformStream,
  TextEncoderStream: streams.TextEncoderStream,
  TextDecoderStream: streams.TextDecoderStream,
  structuredClone: (value: unknown, options?: { transfer?: unknown[] }) => {
    if (options?.transfer?.length) throw new TypeError('Transfer lists are not supported in the Node 16 host')
    return deserialize(serialize(value))
  },
}
const fetchFamily = new Set(['fetch', 'Headers', 'Request', 'Response', 'FormData', 'Blob', 'File'])
for (const [name, value] of Object.entries(globals)) {
  if (Number(process.versions.node.split('.')[0]) === 16 && fetchFamily.has(name) || !(name in globalThis)) {
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true })
  }
}
if (!AbortSignal.any) Object.defineProperty(AbortSignal, 'any', { value: anySignal, configurable: true })
if (!AbortSignal.timeout) Object.defineProperty(AbortSignal, 'timeout', { configurable: true, value: (milliseconds: number) => {
  if (!Number.isInteger(milliseconds) || milliseconds < 0 || milliseconds > 2 ** 32 - 1) throw new RangeError('Invalid timeout')
  const controller = new AbortController()
  setTimeout(() => controller.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')), milliseconds).unref()
  return controller.signal
} })
if (!URL.canParse) Object.defineProperty(URL, 'canParse', { configurable: true, value: (url: string, base?: string) => {
  try { new URL(url, base); return true } catch { return false }
} })
if (!Readable.toWeb) Object.defineProperty(Readable, 'toWeb', { value: readableToWeb, configurable: true })
if (!Readable.fromWeb) Object.defineProperty(Readable, 'fromWeb', { value: readableFromWeb, configurable: true })
