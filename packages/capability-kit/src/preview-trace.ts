/**
 * [INPUT]: 截图请求标识、固定阶段名及不含页面正文的诊断字段。
 * [OUTPUT]: 输出阶段开始、结束、失败和持续等待日志，不改变任务超时或取消行为。
 * [POS]: 桌面与设计进程共用的截图诊断格式。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
type Fields = Record<string, string | number | boolean | undefined>

export function createPreviewTrace(requestId: string, component: string, log: (line: string) => void = console.info) {
  const started = performance.now()
  let closed = false
  const timers = new Set<ReturnType<typeof setInterval>>()
  const event = (stage: string, status: string, fields: Fields = {}) => {
    // 诊断输出失败不能改变截图结果；调用方只能传标识、计数和状态，不能传 HTML、URL、凭据或原始错误文本。
    try { log('[preview-trace] ' + JSON.stringify({ request_id: requestId, component, stage, status, pid: process.pid, elapsed_ms: Math.round(performance.now() - started), ...fields })) } catch {}
  }
  const step = async <T>(stage: string, run: () => T | Promise<T>): Promise<T> => {
    const at = performance.now()
    event(stage, 'start')
    const timer = closed ? undefined : setInterval(() => event(stage, 'pending', { stage_ms: Math.round(performance.now() - at) }), 15_000)
    timer?.unref()
    if (timer) timers.add(timer)
    try {
      const result = await run()
      event(stage, 'done', { stage_ms: Math.round(performance.now() - at) })
      return result
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code
      event(stage, 'error', {
        stage_ms: Math.round(performance.now() - at),
        error_name: error instanceof Error && /^[a-zA-Z0-9_]{1,64}$/.test(error.name) ? error.name : 'Error',
        error_code: typeof code === 'number' || typeof code === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(code) ? code : undefined,
      })
      throw error
    } finally { clearInterval(timer); if (timer) timers.delete(timer) }
  }
  return { event, step, close() { closed = true; for (const timer of timers) clearInterval(timer); timers.clear() } }
}

export type PreviewTrace = ReturnType<typeof createPreviewTrace>
