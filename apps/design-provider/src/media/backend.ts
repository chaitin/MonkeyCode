/**
 * [INPUT]: 依赖媒体模型配置与现有 fetch 注入。
 * [OUTPUT]: 提供生图提交、轮询和结果读取。
 * [POS]: 图片网关适配器；会话归属只附在任务创建请求。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { MediaProviderError } from './errors.ts'
import type { GenerateImageInput, GeneratedImage, ResolvedMediaModel } from './types.ts'

interface ImageTask {
  id: string
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'unknown' | 'expired'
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

export async function generateBackendImage(config: ResolvedMediaModel, input: GenerateImageInput, fetchImpl: typeof globalThis.fetch = globalThis.fetch, log: (line: string) => void = () => {}): Promise<GeneratedImage> {
  if (config.protocol !== 'monkeyai_image') throw new MediaProviderError('unsupported_media_protocol')
  const startedAt = Date.now()
  const operation = input.images?.length ? 'edit' : 'generate'
  const parameters = normalizeParameters(input.parameters)
  log(`media backend start operation=${operation} model_id=${config.id} references=${input.images?.length ?? 0} parameters=${JSON.stringify(parameters)}`)
  try {
    const deadline = startedAt + (config.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    const references = input.images?.length ? await Promise.all(input.images.map(image => upload(config, image.data, image.mimeType, fetchImpl))) : []
    const body = input.images?.length
      ? { model: config.model, prompt: input.prompt, images: references.map(file_id => ({ file_id })), ...parameters }
      : { model: config.model, prompt: input.prompt, ...parameters }
    const route = input.images?.length ? 'images/edits' : 'images/generations'
    let task = await requestJson<ImageTask>(config, route, { method: 'POST', body: JSON.stringify(body), headers: sessionHeaders(config) }, fetchImpl)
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
    if (task.status !== 'succeeded' || !task.outputs?.length) throw new MediaProviderError(`media_generation_${task.status}`)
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

function normalizeParameters(value: Record<string, unknown>): Record<string, unknown> {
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
  return parameters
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
