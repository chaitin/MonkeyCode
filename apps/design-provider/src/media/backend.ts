/**
 * [INPUT]: 依赖媒体模型配置与现有 fetch 注入。
 * [OUTPUT]: 提供生图提交、接单持久化回调、按原任务 ID 恢复轮询和结果读取；异常保留任务/模型标识及网关错误原因，不自动重提。
 * [POS]: 图片网关适配器；会话归属只附在任务创建请求。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { MediaProviderError } from './errors.ts'
import type { GenerateImageInput, GeneratedImage, MediaTaskOptions, ResolvedMediaModel } from './types.ts'

interface ImageTask {
  id: string
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'unknown' | 'expired'
  error_code?: string
  error_message?: string
  outputs?: Array<{ url: string; mime_type: string }>
}

const POLL_MS = 500
const DEFAULT_TIMEOUT_MS = 360_000
const IMAGE_PARAMETER_NAMES = new Set(['quality', 'aspect_ratio', 'count'])

export function backendUpscaleParameters(scale: 2 | 4, ratio: string, parameters: Record<string, unknown>): Record<string, unknown> {
  return { ...parameters, quality: `${scale}K`, aspect_ratio: ratio }
}

export function backendEditParameters(ratio: string, parameters: Record<string, unknown>): Record<string, unknown> {
  return { ...parameters, aspect_ratio: ratio }
}

export async function generateBackendImage(config: ResolvedMediaModel, input: GenerateImageInput, fetchImpl: typeof globalThis.fetch = globalThis.fetch, log: (line: string) => void = () => {}, taskOptions: MediaTaskOptions = {}): Promise<GeneratedImage> {
  if (config.protocol !== 'monkeyai_image') throw new MediaProviderError('unsupported_media_protocol')
  const startedAt = Date.now()
  const operation = input.images?.length ? 'edit' : 'generate'
  const parameters = taskOptions.resume ? input.parameters : normalizeParameters(input.parameters, config, input.preserveQuality ?? false)
  if (JSON.stringify(parameters) !== JSON.stringify(input.parameters)) log(`media backend parameters adjusted requested=${JSON.stringify(input.parameters)} effective=${JSON.stringify(parameters)}`)
  log(`media backend start operation=${operation} model_id=${config.id} references=${input.images?.length ?? 0} parameters=${JSON.stringify(parameters)}`)
  try {
    const deadline = startedAt + (config.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    const references = !taskOptions.resume && input.images?.length ? await Promise.all(input.images.map(image => upload(config, image.data, image.mimeType, fetchImpl))) : []
    const body = input.images?.length
      ? { model: config.model, prompt: input.prompt, images: references.map(file_id => ({ file_id })), ...parameters }
      : { model: config.model, prompt: input.prompt, ...parameters }
    const route = input.images?.length ? 'images/edits' : 'images/generations'
    let task = taskOptions.resume
      ? await requestJson<ImageTask>(config, `images/tasks/${encodeURIComponent(taskOptions.resume.id)}`, {}, fetchImpl)
      : await requestJson<ImageTask>(config, route, { method: 'POST', body: JSON.stringify(body), headers: sessionHeaders(config) }, fetchImpl)
    if (typeof task.id !== 'string' || !task.id) throw new MediaProviderError('media_task_invalid_id')
    if (!taskOptions.resume) await taskOptions.accepted?.({ id: task.id, baseUrl: config.baseUrl, modelId: config.id, providerModel: config.model })
    let status = task.status
    log(`media backend task accepted operation=${operation} task_id=${task.id} status=${status}`)
    while (task.status === 'pending' || task.status === 'running') {
      if (Date.now() >= deadline) throw new MediaProviderError('media_generation_timeout')
      await new Promise(resolve => setTimeout(resolve, POLL_MS))
      task = await requestJson<ImageTask>(config, `images/tasks/${encodeURIComponent(task.id)}`, {}, fetchImpl)
      if (task.status !== status) {
        status = task.status
        log(`media backend task status task_id=${task.id} status=${status}`)
      }
    }
    const taskContext = `task_id=${task.id}:model_id=${config.id}`
    if (task.status !== 'succeeded') {
      const reason = [task.error_code, task.error_message].filter(value => typeof value === 'string' && value.trim()).join(':')
      const explanation = task.status === 'unknown'
        ? '网关无法确认图片任务结果；请先核对原任务和扣费记录，不要直接重新提交。'
        : '图片任务未成功，网关未提供具体原因。'
      const detail = task.status === 'unknown' && reason ? `${reason}:${explanation}` : reason || explanation
      throw new MediaProviderError(`media_generation_${task.status}:${taskContext}:${detail}`)
    }
    if (!task.outputs?.length) throw new MediaProviderError(`media_output_missing:${taskContext}`)
    const output = task.outputs[0]!
    const url = gatewayUrl(config, output.url)
    const response = await fetchImpl(url, { headers: { 'X-Api-Key': config.apiKey, Accept: 'image/png, image/jpeg, image/webp' } })
    if (!response.ok) throw new MediaProviderError(`media_output_download_failed:${response.status}`)
    const mimeType = response.headers.get('content-type')?.split(';')[0] || output.mime_type
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(mimeType)) throw new MediaProviderError('media_output_invalid_content_type')
    const data = Buffer.from(await response.arrayBuffer())
    log(`media backend complete operation=${operation} task_id=${task.id} duration_ms=${Date.now() - startedAt} outputs=${task.outputs.length} bytes=${data.length} mime_type=${mimeType}`)
    return { data, mimeType }
  } catch (error) {
    const reason = error instanceof Error ? error.message.replace(/[\r\n]+/g, ' ') : String(error)
    log(`media backend failed operation=${operation} model_id=${config.id} duration_ms=${Date.now() - startedAt} error=${reason}`)
    throw error
  }
}

async function upload(config: ResolvedMediaModel, data: Buffer, mimeType: string, fetchImpl: typeof globalThis.fetch): Promise<string> {
  const form = new FormData()
  form.append('file', new Blob([data], { type: mimeType }), `reference.${extension(mimeType)}`)
  const response = await fetchImpl(gatewayUrl(config, 'images/inputs'), { method: 'POST', headers: { 'X-Api-Key': config.apiKey, Accept: 'application/json' }, body: form })
  const value = await responseJson(response)
  if (!response.ok || typeof value.file_id !== 'string' || !value.file_id) throw new MediaProviderError(errorMessage(response, value))
  return value.file_id
}

async function requestJson<T>(config: ResolvedMediaModel, path: string, init: RequestInit, fetchImpl: typeof globalThis.fetch): Promise<T> {
  const response = await fetchImpl(gatewayUrl(config, path), {
    ...init,
    headers: { 'X-Api-Key': config.apiKey, Accept: 'application/json', 'Content-Type': 'application/json', ...init.headers },
  })
  const value = await responseJson(response)
  if (!response.ok) throw new MediaProviderError(errorMessage(response, value))
  return value as T
}

function gatewayUrl(config: ResolvedMediaModel, path: string): string {
  const base = new URL(config.baseUrl)
  const url = /^https?:\/\//.test(path) ? new URL(path) : path.startsWith('/') ? new URL(path, base.origin) : new URL(path, config.baseUrl.replace(/\/+$/, '') + '/')
  if (url.origin !== base.origin) throw new MediaProviderError('media_output_invalid_origin')
  return url.toString()
}

function normalizeParameters(value: Record<string, unknown>, model: ResolvedMediaModel, preserveQuality: boolean): Record<string, unknown> {
  for (const key of Object.keys(value)) if (!IMAGE_PARAMETER_NAMES.has(key)) throw new MediaProviderError(`unsupported_media_parameter:${key}`)
  const parameters: Record<string, unknown> = {}
  if (value.quality !== undefined) {
    const quality = stringParameter(value.quality)
    if (!quality || !['1K', '2K', '4K'].includes(quality)) throw new MediaProviderError('invalid_media_quality')
    parameters.quality = quality
  }
  if (value.aspect_ratio !== undefined) {
    const aspectRatio = stringParameter(value.aspect_ratio)
    if (!aspectRatio || !validAspectRatio(aspectRatio)) throw new MediaProviderError('invalid_media_aspect_ratio')
    parameters.aspect_ratio = aspectRatio
  }
  if (value.count !== undefined) {
    if (value.count !== 1) throw new MediaProviderError('invalid_media_count')
    parameters.count = value.count
  }
  normalizeModelCombination(parameters, model, preserveQuality)
  return parameters
}

function normalizeModelCombination(parameters: Record<string, unknown>, model: ResolvedMediaModel, preserveQuality: boolean): void {
  const config = model.config
  if (!config) return
  const qualities = config.qualities?.filter(nonEmptyString) ?? []
  const ratios = config.aspect_ratios?.filter(nonEmptyString) ?? []
  const requestedQuality = parameters.quality as string | undefined
  const requestedRatio = parameters.aspect_ratio as string | undefined

  if (requestedRatio && ratios.length && !ratios.includes(requestedRatio)) throw unsupportedCombination(requestedQuality, requestedRatio, config.allowed_aspect_ratios, qualities, ratios)

  if (requestedRatio) {
    const candidates = qualities.filter(quality => supportsRatio(quality, requestedRatio, config.allowed_aspect_ratios))
    if (!candidates.length && qualities.length) throw unsupportedCombination(requestedQuality, requestedRatio, config.allowed_aspect_ratios, qualities, ratios)
    if (preserveQuality && requestedQuality && !candidates.includes(requestedQuality)) throw unsupportedCombination(requestedQuality, requestedRatio, config.allowed_aspect_ratios, qualities, ratios)
    if (!requestedQuality || !candidates.includes(requestedQuality)) {
      const quality = compatibleQuality(requestedQuality, config.default_quality, candidates)
      if (quality) parameters.quality = quality
    }
    return
  }

  if (requestedQuality && qualities.length && !qualities.includes(requestedQuality)) parameters.quality = preferredQuality(config.default_quality, qualities)
  const quality = parameters.quality as string | undefined
  if (!quality) return
  const allowed = config.allowed_aspect_ratios?.[quality]?.filter(nonEmptyString)
  if (allowed?.length && config.default_aspect_ratio && !allowed.includes(config.default_aspect_ratio)) parameters.aspect_ratio = allowed[0]
}

function supportsRatio(quality: string, ratio: string, allowed: Record<string, string[]> | undefined): boolean {
  const ratios = allowed?.[quality]
  return !ratios || ratios.includes(ratio)
}

function preferredQuality(defaultQuality: string | undefined, qualities: string[]): string {
  return defaultQuality && qualities.includes(defaultQuality) ? defaultQuality : qualities[0]!
}

function compatibleQuality(requestedQuality: string | undefined, defaultQuality: string | undefined, candidates: string[]): string | undefined {
  const requested = requestedQuality ? /^([1-9][0-9]*)K$/.exec(requestedQuality)?.[1] : undefined
  if (requested) {
    const maximum = Number(requested)
    const ranked = candidates
      .map(quality => ({ quality, rank: Number(/^([1-9][0-9]*)K$/.exec(quality)?.[1] ?? Number.NaN) }))
      .filter(item => Number.isFinite(item.rank) && item.rank <= maximum)
      .sort((a, b) => b.rank - a.rank)
    if (ranked[0]) return ranked[0].quality
  }
  return defaultQuality && candidates.includes(defaultQuality) ? defaultQuality : candidates[0]
}

function unsupportedCombination(quality: string | undefined, ratio: string, allowed: Record<string, string[]> | undefined, qualities: string[], ratios: string[]): MediaProviderError {
  const combinations = qualities.flatMap(item => (allowed?.[item] ?? ratios).map(aspect => `${item}+${aspect}`))
  return new MediaProviderError(`unsupported_media_parameter_combination:quality=${quality ?? 'default'},aspect_ratio=${ratio},allowed=${combinations.join(',')}`)
}

function nonEmptyString(value: string): boolean {
  return typeof value === 'string' && Boolean(value.trim())
}

function validAspectRatio(value: string): boolean {
  const match = /^([1-9][0-9]*):([1-9][0-9]*)$/.exec(value)
  return Boolean(match && Number(match[1]) <= 32 && Number(match[2]) <= 32)
}

function stringParameter(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !value.trim()) throw new MediaProviderError('invalid_media_parameters')
  return value.trim()
}

async function responseJson(response: Response): Promise<Record<string, unknown>> {
  try { return await response.json() as Record<string, unknown> } catch { return {} }
}

function errorMessage(response: Response, value: Record<string, unknown>): string {
  const nested = typeof value.error === 'object' && value.error !== null ? value.error as Record<string, unknown> : undefined
  const message = typeof value.message === 'string'
    ? value.message
    : typeof value.error === 'string'
      ? value.error
      : typeof nested?.message === 'string'
        ? nested.message
        : `HTTP ${response.status}`
  const code = typeof nested?.code === 'string' ? `${nested.code}:` : ''
  return `media_backend_error:${response.status}:${code}${message}`
}

function extension(mimeType: string): string {
  if (mimeType === 'image/jpeg') return 'jpg'
  if (mimeType === 'image/webp') return 'webp'
  return 'png'
}

/** 会话归属只用于创建图片任务，不附加到图片下载请求。 */
function sessionHeaders(config: ResolvedMediaModel): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const name of ['X-MAI-Session-ID', 'X-MAI-Parent-Session-ID']) {
    const value = config.headers?.[name]
    if (value && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) headers[name] = value
  }
  return headers
}
