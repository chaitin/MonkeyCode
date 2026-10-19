/**
 * [INPUT]: 依赖视频模型配置、参考图片与 fetch。
 * [OUTPUT]: 按目录默认值/模式约束提交视频及音频参数，接单持久化、原 ID 恢复、有限重试、轮询下载，并从 MP4 补齐缺失尺寸。
 * [POS]: MonkeyAI 视频网关适配器；供应商差异由服务端屏蔽。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { MAX_VIDEO_DURATION_SECONDS, VIDEO_RESOLUTIONS, VIDEO_ASPECT_RATIOS, videoParameterConstraint, videoParameterAllowed } from '@monkeyai/protocol'
import { readVideoDimensions } from './video-metadata.ts'
import { MediaProviderError } from './errors.ts'
import type { GenerateVideoInput, GeneratedVideo, MediaTaskOptions, ResolvedVideoModel } from './types.ts'

interface VideoTask {
  id: string
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'unknown' | 'expired'
  error_code?: string
  error_message?: string
  output?: {
    url: string
    mime_type: string
    width?: number
    height?: number
    duration_ms: number
    byte_size: number
  }
}

const POLL_MS = 500
const DEFAULT_TIMEOUT_MS = 20 * 60_000
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024
const MAX_RETRIES = 2
const PERMANENT_FAILURE = /invalid|unsupported|policy|moderation|content_filter|safety|sensitive|copyright|auth|permission|quota|balance|credit|billing|审核|违规|余额/i
const VIDEO_PARAMETER_NAMES = new Set(['resolution', 'aspect_ratio', 'duration_seconds', 'generate_audio', 'seed'])

export async function generateBackendVideo(config: ResolvedVideoModel, input: GenerateVideoInput, fetchImpl: typeof globalThis.fetch = globalThis.fetch, log: (line: string) => void = () => {}, onProgress?: (status: string, elapsedMs: number) => void, taskOptions: MediaTaskOptions = {}): Promise<GeneratedVideo> {
  if (config.protocol !== 'monkeyai_video') throw new MediaProviderError('unsupported_media_protocol')
  const startedAt = Date.now()
  const parameters = taskOptions.resume ? input.parameters : normalizeVideoParameters(input.parameters, config, input.mode)
  log(`media video backend start mode=${input.mode} model_id=${config.id} references=${input.references.length} parameters=${JSON.stringify(parameters)}`)
  try {
    const deadline = startedAt + (config.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    const retry = <T>(operation: () => Promise<T>, canRetry: (error: unknown) => boolean) => retryVideoOperation(operation, canRetry, deadline, (attempt, error) => {
      const reason = error instanceof Error ? error.message : String(error)
      log(`media video retry attempt=${attempt}/${MAX_RETRIES} error=${reason.replace(/[\r\n]+/g, ' ')}`)
      onProgress?.(`正在重试 ${attempt}/${MAX_RETRIES}：${reason}`, Date.now() - startedAt)
    })
    const references = await Promise.all((taskOptions.resume ? [] : input.references).map(async reference => ({
      role: reference.role,
      file_id: await retry(() => upload(config, reference.source.data, reference.source.mimeType, fetchImpl, deadline), transientFailure),
      ...(reference.start_seconds === undefined ? {} : { start_seconds: reference.start_seconds }),
      ...(reference.require_audio === undefined ? {} : { require_audio: reference.require_audio }),
    })))
    const task = await retry(async () => {
      // A lost submission response may already have created a billable task. Only explicit rate limits are safe to resend.
      let task = taskOptions.resume
        ? await retry(() => requestJson<VideoTask>(config, `videos/tasks/${encodeURIComponent(taskOptions.resume!.id)}`, {}, fetchImpl, deadline), transientFailure)
        : await retry(() => requestJson<VideoTask>(config, 'videos/generations', {
        method: 'POST',
        body: JSON.stringify({ model: config.model, mode: input.mode, prompt: input.prompt, params: parameters, ...(references.length ? { references } : {}) }),
        headers: sessionHeaders(config),
      }, fetchImpl, deadline), error => error instanceof MediaProviderError && error.status === 429 && !PERMANENT_FAILURE.test(error.message))
      if (typeof task.id !== 'string' || !task.id) throw new MediaProviderError('media_task_invalid_id')
      if (!taskOptions.resume) await taskOptions.accepted?.({ id: task.id, baseUrl: config.baseUrl, modelId: config.id, providerModel: config.model })
      let status = task.status, lastProgressAt = 0
      log(`media video task accepted task_id=${task.id} status=${status}`)
      onProgress?.(status, Date.now() - startedAt)
      while (task.status === 'pending' || task.status === 'running') {
        if (Date.now() >= deadline) throw new MediaProviderError('media_video_generation_timeout')
        await new Promise(resolve => setTimeout(resolve, POLL_MS))
        const taskId = task.id
        task = await retry(() => requestJson<VideoTask>(config, `videos/tasks/${encodeURIComponent(taskId)}`, {}, fetchImpl, deadline), transientFailure)
        const now = Date.now()
        if (task.status !== status) {
          status = task.status
          log(`media video task status task_id=${task.id} status=${status}`)
        }
        if (now - lastProgressAt >= 5_000 || task.status !== 'pending' && task.status !== 'running') {
          lastProgressAt = now
          onProgress?.(task.status, now - startedAt)
        }
      }
      if (task.status !== 'succeeded' || !task.output) throw new MediaProviderError(`media_video_generation_${task.status}${task.error_code ? `:${task.error_code}` : ''}${task.error_message ? `:${task.error_message}` : ''}`)
      return task
    }, error => !taskOptions.resume && error instanceof MediaProviderError && error.message.startsWith('media_video_generation_failed') && !PERMANENT_FAILURE.test(error.message))
    const output = task.output!
    if (!Number.isSafeInteger(output.duration_ms) || output.duration_ms <= 0) throw new MediaProviderError('media_video_output_invalid_metadata')
    const result = await retry(async () => {
      const response = await fetchImpl(gatewayUrl(config, output.url), { redirect: 'error', signal: requestSignal(deadline), headers: { 'X-Api-Key': config.apiKey, Accept: 'video/mp4, video/webm' } })
      if (!response.ok) throw new MediaProviderError(`media_video_output_download_failed:${errorMessage(response, await responseJson(response))}`, response.status)
      const declaredLength = Number(response.headers.get('content-length') ?? output.byte_size)
      if (!Number.isFinite(declaredLength) || declaredLength < 1 || declaredLength > MAX_OUTPUT_BYTES) throw new MediaProviderError('media_video_output_invalid_size')
      const mimeType = response.headers.get('content-type')?.split(';')[0] || output.mime_type
      if (!['video/mp4', 'video/webm'].includes(mimeType)) throw new MediaProviderError('media_video_output_invalid_content_type')
      const data = Buffer.from(await response.arrayBuffer())
      if (!data.length || data.length > MAX_OUTPUT_BYTES || output.byte_size > 0 && data.length !== output.byte_size) throw new MediaProviderError('media_video_output_invalid_size')
      return { data, mimeType }
    }, transientFailure)
    log(`media video backend complete task_id=${task.id} duration_ms=${Date.now() - startedAt} bytes=${result.data.length} mime_type=${result.mimeType}`)
    const validDimension = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) > 0 && Number(value) <= 8192
    const dimensions = validDimension(output.width) && validDimension(output.height)
      ? { width: output.width, height: output.height }
      : readVideoDimensions(result.data, result.mimeType)
    if (!dimensions) throw new MediaProviderError('media_video_output_invalid_metadata')
    return { ...result, ...dimensions, durationMs: output.duration_ms, taskId: task.id }
  } catch (error) {
    const reason = error instanceof Error ? error.message.replace(/[\r\n]+/g, ' ') : String(error)
    log(`media video backend failed mode=${input.mode} model_id=${config.id} duration_ms=${Date.now() - startedAt} error=${reason}`)
    throw error
  }
}

async function upload(config: ResolvedVideoModel, data: Buffer, mimeType: string, fetchImpl: typeof globalThis.fetch, deadline: number): Promise<string> {
  const extensions: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'audio/wav': 'wav', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'video/mp4': 'mp4', 'video/webm': 'webm' }
  const extension = extensions[mimeType]
  if (!extension) throw new MediaProviderError('media_video_reference_invalid_content_type')
  if (!data.length || data.length > (mimeType.startsWith('image/') ? 10 : 30) * 1024 * 1024) throw new MediaProviderError('media_video_reference_invalid_size')
  const form = new FormData()
  form.append('file', new Blob([data], { type: mimeType }), `reference.${extension}`)
  const response = await fetchImpl(gatewayUrl(config, 'videos/inputs'), { method: 'POST', redirect: 'error', signal: requestSignal(deadline), headers: { 'X-Api-Key': config.apiKey, Accept: 'application/json' }, body: form })
  const value = await responseJson(response)
  if (!response.ok || typeof value.file_id !== 'string' || !value.file_id) throw new MediaProviderError(errorMessage(response, value), response.status)
  return value.file_id
}

async function requestJson<T>(config: ResolvedVideoModel, path: string, init: RequestInit, fetchImpl: typeof globalThis.fetch, deadline: number): Promise<T> {
  const response = await fetchImpl(gatewayUrl(config, path), {
    ...init,
    redirect: 'error',
    signal: requestSignal(deadline),
    headers: { 'X-Api-Key': config.apiKey, Accept: 'application/json', 'Content-Type': 'application/json', ...init.headers },
  })
  const value = await responseJson(response)
  if (!response.ok) throw new MediaProviderError(errorMessage(response, value), response.status)
  return value as T
}

function requestSignal(deadline: number): AbortSignal {
  const remaining = deadline - Date.now()
  if (remaining <= 0) throw new MediaProviderError('media_video_generation_timeout')
  return AbortSignal.timeout(Math.min(remaining, 120_000))
}

function transientFailure(error: unknown): boolean {
  if (error instanceof MediaProviderError) return !PERMANENT_FAILURE.test(error.message) && (error.status === 429 || error.status !== undefined && error.status >= 500 && error.status <= 599)
  return error instanceof TypeError || error instanceof SyntaxError || error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name)
}

async function retryVideoOperation<T>(operation: () => Promise<T>, canRetry: (error: unknown) => boolean, deadline: number, onRetry: (attempt: number, error: unknown) => void): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    if (Date.now() >= deadline) throw new MediaProviderError('media_video_generation_timeout')
    try { return await operation() } catch (error) {
      const delay = 1000 * 2 ** attempt
      if (attempt >= MAX_RETRIES || !canRetry(error) || Date.now() + delay >= deadline) throw error
      onRetry(attempt + 1, error)
      await new Promise(resolve => setTimeout(resolve, delay))
    }
  }
}

function normalizeVideoParameters(value: Record<string, unknown>, config: ResolvedVideoModel, mode: GenerateVideoInput['mode']): Record<string, unknown> {
  if (config.config && !config.config.modes.includes(mode)) throw new MediaProviderError(`unsupported_media_video_mode:${mode}`)
  for (const key of Object.keys(value)) if (!VIDEO_PARAMETER_NAMES.has(key)) throw new MediaProviderError(`unsupported_media_video_parameter:${key}`)
  const parameters: Record<string, unknown> = { ...config.config?.defaults?.[mode], ...value }
  if (parameters.resolution !== undefined) {
    if (typeof parameters.resolution !== 'string' || !(VIDEO_RESOLUTIONS as readonly string[]).includes(parameters.resolution)) throw new MediaProviderError('invalid_media_video_resolution')
  }
  if (parameters.aspect_ratio !== undefined) {
    if (typeof parameters.aspect_ratio !== 'string' || !(VIDEO_ASPECT_RATIOS as readonly string[]).includes(parameters.aspect_ratio)) throw new MediaProviderError('invalid_media_video_aspect_ratio')
  }
  if (parameters.duration_seconds !== undefined) {
    if (!Number.isInteger(parameters.duration_seconds) || Number(parameters.duration_seconds) < 1 || Number(parameters.duration_seconds) > MAX_VIDEO_DURATION_SECONDS) throw new MediaProviderError('invalid_media_video_duration')
  }
  if (parameters.generate_audio !== undefined && typeof parameters.generate_audio !== 'boolean') throw new MediaProviderError('invalid_media_video_audio')
  if (parameters.seed !== undefined && !Number.isSafeInteger(parameters.seed)) throw new MediaProviderError('invalid_media_video_seed')
  if (config.config) {
    const definitions = new Map(config.config.params.map(parameter => [parameter.name, parameter]))
    for (const [name, parameter] of Object.entries(parameters)) {
      const definition = definitions.get(name)
      if (!definition) throw new MediaProviderError(`unsupported_media_video_parameter:${name}`)
      const constraint = videoParameterConstraint(config.config, mode, name, parameters)!
      if (!videoParameterAllowed(parameter, definition, constraint)) throw new MediaProviderError(`unsupported_media_video_parameter_value:${name}:${String(parameter)}`)
    }
  } else if (parameters.generate_audio !== undefined || parameters.seed !== undefined) {
    throw new MediaProviderError(`unsupported_media_video_parameter:${parameters.seed !== undefined ? 'seed' : 'generate_audio'}`)
  }
  return parameters
}

function gatewayUrl(config: ResolvedVideoModel, path: string): string {
  const base = new URL(config.baseUrl)
  const url = /^https?:\/\//.test(path) ? new URL(path) : path.startsWith('/') ? new URL(path, base.origin) : new URL(path, config.baseUrl.replace(/\/+$/, '') + '/')
  if (url.origin !== base.origin) throw new MediaProviderError('media_video_output_invalid_origin')
  return url.toString()
}

async function responseJson(response: Response): Promise<Record<string, unknown>> {
  try { return await response.json() as Record<string, unknown> } catch (error) {
    if (response.ok) throw error
    return {}
  }
}

function errorMessage(response: Response, value: Record<string, unknown>): string {
  const nested = typeof value.error === 'object' && value.error !== null ? value.error as Record<string, unknown> : undefined
  const message = typeof value.message === 'string' ? value.message : typeof value.error === 'string' ? value.error : typeof nested?.message === 'string' ? nested.message : `HTTP ${response.status}`
  const code = typeof nested?.code === 'string' ? `${nested.code}:` : ''
  return `media_video_backend_error:${response.status}:${code}${message}`
}

function sessionHeaders(config: ResolvedVideoModel): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const name of ['X-MAI-Session-ID', 'X-MAI-Parent-Session-ID']) {
    const value = config.headers?.[name]
    if (value && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) headers[name] = value
  }
  return headers
}
