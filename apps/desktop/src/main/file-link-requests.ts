/**
 * [INPUT]: 依赖窗口发送函数、当前账号检查和精确文件引用。
 * [OUTPUT]: 按精确引用和资源/下载用途申请短期链接，关联结果并回收取消或超时等待。
 * [POS]: 原生预览到现有 ACP 连接的只读接缝；不创建另一份用户凭据。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { randomUUID } from 'node:crypto'
import { ErrorCode, type DeviceFileLink, type DeviceFileRef, type FilePurpose } from '@monkeyai/protocol'
import type { NativeFileLinkRequest, NativeFileLinkReply } from '@monkeyai/host-bridge'

interface Pending {
  resolve(value: DeviceFileLink): void
  reject(error: Error): void
  timer: ReturnType<typeof setTimeout>
  abort: () => void
}
export class FileLinkRequests {
  private pending = new Map<string, Pending>()
  private closed = false
  private readonly send: (request: NativeFileLinkRequest) => void
  private readonly assertCurrent: () => void
  constructor(send: (request: NativeFileLinkRequest) => void, assertCurrent: () => void) { this.send = send; this.assertCurrent = assertCurrent }

  request(fileRef: DeviceFileRef, refresh: boolean, signal: AbortSignal, purpose?: FilePurpose): Promise<DeviceFileLink> {
    this.assertCurrent()
    if (this.closed || signal.aborted) return Promise.reject(new Error(ErrorCode.deviceTargetChanged))
    if (this.pending.size >= 64) return Promise.reject(new Error(ErrorCode.fileTransferBusy))
    const id = randomUUID()
    return new Promise((resolve, reject) => {
      const stop = () => this.finish(id, undefined, new Error(ErrorCode.fileReadFailed))
      const timer = setTimeout(stop, 15_000)
      timer.unref?.()
      signal.addEventListener('abort', stop, { once: true })
      this.pending.set(id, { resolve, reject, timer, abort: () => signal.removeEventListener('abort', stop) })
      try { this.send({ id, fileRef, refresh, ...(purpose ? { purpose } : {}) }) }
      catch { this.finish(id, undefined, new Error(ErrorCode.fileReadFailed)) }
    })
  }

  reply(value: NativeFileLinkReply): void {
    this.assertCurrent()
    if (this.closed || !this.pending.has(value.id)) return
    if (value.link) this.finish(value.id, value.link)
    else this.finish(value.id, undefined, new Error(value.error === ErrorCode.fileAccessDenied ? ErrorCode.fileAccessDenied : ErrorCode.fileReadFailed))
  }
  private finish(id: string, value?: DeviceFileLink, error?: Error): void {
    const pending = this.pending.get(id)
    if (!pending) return
    this.pending.delete(id); clearTimeout(pending.timer); pending.abort()
    if (error || !value) pending.reject(error ?? new Error(ErrorCode.fileReadFailed))
    else pending.resolve(value)
  }
  close(): void {
    this.closed = true
    for (const id of this.pending.keys()) this.finish(id, undefined, new Error(ErrorCode.deviceTargetChanged))
  }
}
