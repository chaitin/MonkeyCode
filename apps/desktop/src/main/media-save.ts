/**
 * [INPUT]: 可信来源响应、原生对话框选定的位置、取消信号、作用域检查与共享错误码。
 * [OUTPUT]: 有界流式落盘、长度核验和同目录原子替换；失败只删除本次临时文件。
 * [POS]: 大媒体保存的磁盘边界，不把完整文件放进 renderer 或 IPC。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { randomUUID } from 'node:crypto'
import { open, rename, rm } from 'node:fs/promises'
import { ErrorCode } from '@monkeyai/protocol'

export async function saveMediaStream(response: Response, destination: string, signal: AbortSignal, current: () => void = () => {}) {
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => {})
    throw new Error(response.status === 404 ? ErrorCode.fileUnavailable : response.status === 401 || response.status === 403 ? ErrorCode.fileAccessDenied : response.status === 413 ? ErrorCode.previewTooLarge : ErrorCode.fileDownloadFailed)
  }
  const temporary = `${destination}.monkeyai-${randomUUID()}.part`
  let file: Awaited<ReturnType<typeof open>> | undefined
  const reader = response.body.getReader()
  const abort = () => { void reader.cancel(signal.reason).catch(() => {}) }
  signal.addEventListener('abort', abort, { once: true })
  let bytes = 0
  try {
    file = await open(temporary, 'wx', 0o600)
    for (;;) {
      signal.throwIfAborted(); current()
      let timer: ReturnType<typeof setTimeout> | undefined
      const next = await Promise.race([
        reader.read(),
        new Promise<never>((_resolve, reject) => { timer = setTimeout(() => { reject(new Error(ErrorCode.fileReadTimeout)); void reader.cancel().catch(() => {}) }, 60_000); timer.unref?.() }),
      ]).finally(() => clearTimeout(timer))
      signal.throwIfAborted(); current()
      if (next.done) break
      let offset = 0
      while (offset < next.value.byteLength) {
        const written = await file.write(next.value, offset, next.value.byteLength - offset)
        if (!written.bytesWritten) throw new Error(ErrorCode.fileDownloadFailed)
        offset += written.bytesWritten
      }
      bytes += next.value.byteLength
    }
    const length = response.headers.get('Content-Length')
    if (length !== null && (!/^\d+$/.test(length) || bytes !== Number(length))) throw new Error(ErrorCode.fileDownloadFailed)
    await file.sync(); await file.close(); file = undefined
    signal.throwIfAborted(); current()
    await rename(temporary, destination)
  } finally {
    signal.removeEventListener('abort', abort)
    await reader.cancel().catch(() => {}); reader.releaseLock()
    await file?.close().catch(() => {})
    await rm(temporary, { force: true })
  }
}
