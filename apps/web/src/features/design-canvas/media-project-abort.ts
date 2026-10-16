/** 取消当前消费者的等待，不终止仍被预览或其他导出复用的共享处理任务。 */
export function waitForMediaProjectTask<T>(task: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return task
  return new Promise<T>((resolve, reject) => {
    const cleanup = () => signal.removeEventListener('abort', cancel)
    const cancel = () => { cleanup(); reject(new DOMException('导出已取消', 'AbortError')) }
    signal.addEventListener('abort', cancel, { once: true })
    // 取消后仍接收任务的最终结果/错误，避免迟到的拒绝变成未处理异常。
    task.then(value => { cleanup(); if (signal.aborted) cancel(); else resolve(value) }, error => { cleanup(); reject(error) })
    if (signal.aborted) cancel()
  })
}
