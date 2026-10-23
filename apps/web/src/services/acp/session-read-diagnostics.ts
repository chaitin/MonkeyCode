/**
 * [INPUT]: 依赖宿主结构化诊断入口、可信端点与正文读取进度。
 * [OUTPUT]: 生成请求标识，报告阶段、慢请求与终态；日志故障不影响读取。
 * [POS]: 会话 HTTP 读取的诊断边界；宿主落盘，runtime 用同一标识关联请求。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { SessionReadDiagnostic } from '@monkeyai/host-bridge'
import { DEVICE_UUID_PATTERN, ErrorCode, type RuntimeEndpoint } from '@monkeyai/protocol'
import { host } from '@/services/host'
import type { RuntimeReadProgress } from '@/services/host/runtime-read'

const SLOW_READ_MS = 10_000
const UUID = new RegExp(DEVICE_UUID_PATTERN)
export function sessionReadDiagnostics(endpoint: RuntimeEndpoint, method: SessionReadDiagnostic['method'], sessionId: unknown) {
  const requestId = crypto.randomUUID(), started = performance.now()
  const identity = {
    requestId, method,
    ...(typeof sessionId === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(sessionId) ? { sessionId } : {}),
    ...(endpoint.target ? { machineId: endpoint.target.machineId } : {}),
    ...(endpoint.connectionId && UUID.test(endpoint.connectionId) ? { connectionId: endpoint.connectionId } : {}),
  }
  let stage: SessionReadDiagnostic['stage'] = 'endpoint', stageStarted = started, bytes = 0, status: number | undefined
  const report = (event: SessionReadDiagnostic['event'], reason?: SessionReadDiagnostic['reason']) => {
    const now = performance.now()
    try {
      void host.reportSessionRead?.({ ...identity, event, stage, elapsedMs: Math.round(now - started), stageMs: Math.round(now - stageStarted), bytes, status, reason }).catch(() => {})
    } catch { /* 旧宿主或日志不可用时保留读取行为。 */ }
  }
  const timer = host.reportSessionRead ? setInterval(() => report('slow'), SLOW_READ_MS) : undefined
  const phase = (next: SessionReadDiagnostic['stage']) => {
    if (stage === next) return
    stage = next; stageStarted = performance.now(); report('stage')
  }
  report('stage')
  return {
    requestId,
    progress(value: RuntimeReadProgress) { bytes = value.bytes; status = value.status; phase(value.stage) },
    validate() { phase('validate') },
    finish(event: 'complete' | 'failed', error?: unknown) {
      clearInterval(timer)
      if (event === 'complete') { report('complete'); return }
      let reason: SessionReadDiagnostic['reason'] = 'failed'
      if (error instanceof Error && error.name === 'TimeoutError') reason = 'timeout'
      else if (error instanceof Error && error.name === 'AbortError') reason = 'cancelled'
      else if (error instanceof Error && error.message === ErrorCode.deviceTargetChanged) reason = 'target_changed'
      else if (error instanceof Error && error.message === ErrorCode.sessionReadTooLarge) reason = 'too_large'
      else if (status && status >= 400) reason = 'http_error'
      else if (error instanceof Error && error.message === ErrorCode.sessionReadFailed) reason = 'invalid_response'
      else if (error instanceof TypeError) reason = 'network_error'
      report('failed', reason)
    },
  }
}
