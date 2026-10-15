/**
 * [INPUT]: 依赖 web-security 的路径边界、宿主文件读取与日志回调。
 * [OUTPUT]: 提供 createWebProtocolHandler；关键资源读取失败时有限重试并通知恢复入口。
 * [POS]: 主窗口本地资源传输层；每次重试重新校验真实路径，错误响应不缓存。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { isWebPayloadMissing, resolveWebResource } from './web-security'

// --- 重试预算：正常读取不等待，持续失败约四秒后交给原生恢复入口 ---
const RETRY_DELAYS_MS = [100, 250, 500, 1_000, 2_000]

interface WebProtocolOptions {
  webDir: string
  fetchFile: (url: string) => Promise<Response>
  log: (level: 'info' | 'warn' | 'error', message: string) => void
  onUnavailable: () => void
}

export function createWebProtocolHandler({ webDir, fetchFile, log, onUnavailable }: WebProtocolOptions): (request: Request) => Promise<Response> {
  return async request => {
    const critical = isWebPayloadMissing(request.url)
    for (let attempt = 0; ; attempt++) {
      let status = 503
      let failure: unknown
      let filePath: string | undefined
      try {
        const resource = await resolveWebResource(webDir, request.url)
        if ('status' in resource) {
          status = resource.status
          // 安全拒绝直接返回；重试不能绕过路径与来源校验。
          if (status !== 404) return errorResponse(status)
          if ('error' in resource) failure = resource.error
        } else {
          filePath = resource.path
          const response = await fetchFile(pathToFileURL(filePath).href)
          if (response.ok) {
            if (attempt > 0) log('info', `web payload recovered: ${JSON.stringify({ url: request.url, webDir, path: filePath, attempts: attempt + 1 })}`)
            return response
          }
          status = response.status
          await response.body?.cancel()
        }
      } catch (error) {
        failure = error
      }
      if (!critical) return errorResponse(status)
      if (request.signal.aborted) return errorResponse(status)
      const error = failure as NodeJS.ErrnoException | undefined
      const diagnostic = JSON.stringify({ url: request.url, webDir, path: error?.path ?? filePath, code: error?.code, syscall: error?.syscall, message: error?.message, status, attempts: attempt + 1 })
      if (attempt === RETRY_DELAYS_MS.length) {
        log('error', `web payload unavailable after retries: ${diagnostic}`)
        onUnavailable()
        return errorResponse(status)
      }
      if (attempt === 0) log('warn', `web payload read failed, retrying: ${diagnostic}`)
      try {
        await delay(RETRY_DELAYS_MS[attempt], undefined, { signal: request.signal })
      } catch {
        return errorResponse(status)
      }
    }
  }
}

function errorResponse(status: number): Response {
  return new Response(null, { status, headers: { 'Cache-Control': 'no-store' } })
}
