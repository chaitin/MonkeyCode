/**
 * [INPUT]: 截图总预算及可选的调用方取消信号。
 * [OUTPUT]: 对每个异步阶段应用同一预算；结束后清理计时器和取消监听。
 * [POS]: 截图链路的截止时间与取消边界；原生资源由调用方在 finally 中回收。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export function previewError(code: string): Error {
  return Object.assign(new Error(code), { code })
}

export function createPreviewTask(timeoutMs: number, parent?: AbortSignal, timeoutCode = 'canvas_preview_timeout') {
  const controller = new AbortController()
  const cancel = (reason: unknown = previewError('canvas_preview_cancelled')) => controller.abort(reason)
  const abortParent = () => cancel(parent?.reason)
  if (parent?.aborted) abortParent()
  else parent?.addEventListener('abort', abortParent, { once: true })
  const timer = setTimeout(() => cancel(previewError(timeoutCode)), timeoutMs)
  const check = () => { if (controller.signal.aborted) throw controller.signal.reason }
  const run = <T>(work: () => T | Promise<T>): Promise<T> => new Promise((resolve, reject) => {
    if (controller.signal.aborted) { reject(controller.signal.reason); return }
    const aborted = () => reject(controller.signal.reason)
    controller.signal.addEventListener('abort', aborted, { once: true })
    try {
      Promise.resolve(work()).then(resolve, reject).finally(() => controller.signal.removeEventListener('abort', aborted))
    } catch (error) { controller.signal.removeEventListener('abort', aborted); reject(error) }
  })
  return {
    signal: controller.signal, cancel, check, run,
    close() { clearTimeout(timer); parent?.removeEventListener('abort', abortParent) },
  }
}

export type PreviewTask = ReturnType<typeof createPreviewTask>
