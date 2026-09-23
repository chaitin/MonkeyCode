import { MediaProviderError, type GeneratedImage } from './agnes.ts'
import type { GenerateImageInput, ResolvedMediaModel } from './types.ts'

const ASPECT_RATIOS = new Set(['1:1', '3:4', '4:3', '9:16', '16:9', '2:3', '3:2', '9:19.5', '19.5:9', '9:20', '20:9', '1:2', '2:1', '21:9', '5:2', 'auto'])
const RESOLUTIONS = new Set(['1k', '1.5k', '2k'])
const QUALITIES = new Set(['low', 'medium', 'auto'])

export async function generateGrokImage(config: ResolvedMediaModel, input: GenerateImageInput, fetchImpl: typeof globalThis.fetch = globalThis.fetch): Promise<GeneratedImage> {
  if (config.protocol !== 'grok') throw new MediaProviderError('unsupported_media_protocol')
  if (input.images && (input.images.length < 1 || input.images.length > 5)) throw new MediaProviderError('unsupported_media_reference_count')
  const parameters = normalizeParameters({ ...config.defaultParameters, ...input.parameters })
  const endpoint = input.images?.length ? 'edits' : 'generations'
  const images = input.images?.map(image => ({ url: `data:${image.mimeType};base64,${image.data.toString('base64')}` }))
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), config.timeoutMs ?? 360_000)
  try {
    const response = await fetchImpl(`${config.baseUrl.replace(/\/+$/, '')}/images/${endpoint}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: config.model,
        prompt: input.prompt,
        response_format: 'b64_json',
        ...parameters,
        ...(images?.length === 1 ? { image: images[0] } : images ? { images } : {}),
      }),
      signal: controller.signal,
    })
    const text = await response.text()
    if (!response.ok) throw new MediaProviderError(readError(text, response.status), response.status)
    let body: { data?: Array<{ b64_json?: unknown; url?: unknown; mime_type?: unknown; revised_prompt?: unknown }> }
    try { body = JSON.parse(text) as typeof body } catch { throw new MediaProviderError('media_provider_invalid_response', response.status) }
    const image = body.data?.[0]
    const revisedPrompt = typeof image?.revised_prompt === 'string' ? image.revised_prompt : undefined
    if (typeof image?.b64_json === 'string') {
      const data = Buffer.from(image.b64_json, 'base64')
      const mimeType = typeof image.mime_type === 'string' ? image.mime_type : sniffMime(data) ?? ''
      validateImage(data, mimeType)
      return { data, mimeType, ...(revisedPrompt ? { revisedPrompt } : {}) }
    }
    if (typeof image?.url === 'string') {
      const url = new URL(image.url)
      if (url.protocol !== 'https:') throw new MediaProviderError('media_provider_unsafe_image_url')
      const downloaded = await fetchImpl(url, { signal: controller.signal })
      if (!downloaded.ok) throw new MediaProviderError(`media_image_download_failed_${downloaded.status}`, downloaded.status)
      const data = Buffer.from(await downloaded.arrayBuffer())
      const mimeType = downloaded.headers.get('content-type')?.split(';')[0] || sniffMime(data) || ''
      validateImage(data, mimeType)
      return { data, mimeType, ...(revisedPrompt ? { revisedPrompt } : {}) }
    }
    throw new MediaProviderError('media_provider_missing_image', response.status)
  } catch (error) {
    if (error instanceof MediaProviderError) throw error
    if (controller.signal.aborted) throw new MediaProviderError('media_generation_timeout')
    throw new MediaProviderError('media_generation_failed')
  } finally {
    clearTimeout(timeout)
  }
}

function normalizeParameters(parameters: Record<string, unknown>): Record<string, string> {
  const supported = new Set(['ratio', 'size', 'aspect_ratio', 'resolution', 'quality'])
  if (Object.keys(parameters).some(key => !supported.has(key))) throw new MediaProviderError('invalid_media_parameters')
  if (parameters.ratio !== undefined && parameters.aspect_ratio !== undefined || parameters.size !== undefined && parameters.resolution !== undefined) throw new MediaProviderError('invalid_media_parameters')
  const aspectRatio = parameters.aspect_ratio ?? parameters.ratio
  const requestedResolution = parameters.resolution ?? parameters.size
  if (aspectRatio !== undefined && (typeof aspectRatio !== 'string' || !ASPECT_RATIOS.has(aspectRatio))) throw new MediaProviderError('unsupported_media_image_ratio')
  if (requestedResolution !== undefined && typeof requestedResolution !== 'string') throw new MediaProviderError('invalid_media_parameters')
  const resolution = requestedResolution?.toLowerCase()
  if (resolution !== undefined && !RESOLUTIONS.has(resolution)) throw new MediaProviderError('unsupported_media_image_size')
  if (parameters.quality !== undefined && (typeof parameters.quality !== 'string' || !QUALITIES.has(parameters.quality))) throw new MediaProviderError('unsupported_media_image_quality')
  return {
    ...(aspectRatio ? { aspect_ratio: aspectRatio } : {}),
    ...(resolution ? { resolution } : {}),
    ...(parameters.quality ? { quality: parameters.quality as string } : {}),
  }
}

function validateImage(data: Buffer, mimeType: string): void {
  if (!data.length || data.length > 30 * 1024 * 1024 || sniffMime(data) !== mimeType) throw new MediaProviderError('invalid_generated_image')
}

function sniffMime(data: Buffer): string | null {
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg'
  if (data.subarray(0, 4).toString('ascii') === 'RIFF' && data.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp'
  return null
}

function readError(text: string, status: number): string {
  try {
    const body = JSON.parse(text) as { detail?: unknown; message?: unknown; error?: unknown }
    const error = body.error
    const message = typeof error === 'string'
      ? error
      : error && typeof error === 'object' && !Array.isArray(error) && 'message' in error
        ? (error as { message?: unknown }).message
        : body.detail ?? body.message
    if (typeof message === 'string' && message.trim()) return `media_provider_error_${status}: ${message.slice(0, 500)}`
  } catch { /* non-JSON response */ }
  return `media_provider_error_${status}`
}
