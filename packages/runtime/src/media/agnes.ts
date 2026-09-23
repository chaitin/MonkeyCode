import type { GenerateImageInput, ResolvedMediaModel } from './types.ts'

const PIXEL_SIZES = new Set(['1024x768', '1024x1024', '768x1024'])
const TIER_SIZES = new Set(['1K', '2K', '3K', '4K', ...PIXEL_SIZES])
const RATIOS = new Set(['1:1', '3:4', '4:3', '16:9', '9:16', '2:3', '3:2', '21:9'])

export class MediaProviderError extends Error {
  readonly status?: number
  constructor(message: string, status?: number) {
    super(message)
    this.name = 'MediaProviderError'
    this.status = status
  }
}

export interface GeneratedImage {
  data: Buffer
  mimeType: string
  revisedPrompt?: string
}

export async function generateAgnesImage(config: ResolvedMediaModel, input: GenerateImageInput, fetchImpl: typeof globalThis.fetch = globalThis.fetch): Promise<GeneratedImage> {
  if (config.protocol !== 'agnes') throw new MediaProviderError('unsupported_media_protocol')
  const parameters = { ...config.defaultParameters, ...input.parameters }
  const requestedSize = parameters.size
  const requestedRatio = parameters.ratio
  const inputFidelity = parameters.input_fidelity
  if (inputFidelity !== undefined && inputFidelity !== 'high' && inputFidelity !== 'low') throw new MediaProviderError('invalid_media_parameters')
  if (requestedSize !== undefined && typeof requestedSize !== 'string' || requestedRatio !== undefined && typeof requestedRatio !== 'string') throw new MediaProviderError('invalid_media_parameters')
  const is20 = config.model === 'agnes-image-2.0-flash'
  const size = requestedSize ?? (is20 ? '1024x1024' : '1K')
  if (!(is20 ? PIXEL_SIZES : TIER_SIZES).has(size)) throw new MediaProviderError('unsupported_media_image_size')
  if (is20 && requestedRatio !== undefined) throw new MediaProviderError('agnes_image_2_0_ratio_not_supported')
  if (!is20 && requestedRatio !== undefined && !RATIOS.has(requestedRatio)) throw new MediaProviderError('unsupported_media_image_ratio')

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), config.timeoutMs ?? 360_000)
  try {
    const response = await fetchImpl(`${config.baseUrl.replace(/\/+$/, '')}/images/generations`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: config.model,
        prompt: input.prompt,
        size,
        ...(is20 ? {} : { ratio: requestedRatio ?? '1:1' }),
        return_base64: !input.images?.length,
        extra_body: {
          response_format: 'b64_json',
          ...(inputFidelity ? { input_fidelity: inputFidelity } : {}),
          ...(input.images?.length ? { image: input.images.map(image => `data:${image.mimeType};base64,${image.data.toString('base64')}`) } : {}),
        },
      }),
      signal: controller.signal,
    })
    const text = await response.text()
    if (!response.ok) throw new MediaProviderError(readError(text, response.status), response.status)
    let body: { data?: Array<{ b64_json?: unknown; url?: unknown; revised_prompt?: unknown }> }
    try { body = JSON.parse(text) as typeof body } catch { throw new MediaProviderError('media_provider_invalid_response', response.status) }
    const image = body.data?.[0]
    const revisedPrompt = typeof image?.revised_prompt === 'string' ? image.revised_prompt : undefined
    if (typeof image?.b64_json === 'string') {
      const parsed = decodeImage(image.b64_json)
      return { ...parsed, ...(revisedPrompt ? { revisedPrompt } : {}) }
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

function decodeImage(value: string): { data: Buffer; mimeType: string } {
  const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/s.exec(value)
  const mimeType = match?.[1] ?? 'image/png'
  const data = Buffer.from(match?.[2] ?? value, 'base64')
  validateImage(data, mimeType)
  return { data, mimeType }
}

function validateImage(data: Buffer, mimeType: string): void {
  if (!data.length || data.length > 30 * 1024 * 1024) throw new MediaProviderError('invalid_generated_image')
  const actual = sniffMime(data)
  if (!actual || (mimeType !== actual && !(mimeType === 'image/jpg' && actual === 'image/jpeg'))) throw new MediaProviderError('invalid_generated_image')
}

function sniffMime(data: Buffer): string | null {
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg'
  if (data.subarray(0, 4).toString('ascii') === 'RIFF' && data.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp'
  return null
}

function readError(text: string, status: number): string {
  try {
    const body = JSON.parse(text) as { detail?: unknown; message?: unknown; error?: { message?: unknown } }
    const message = body.error?.message ?? body.detail ?? body.message
    if (typeof message === 'string' && message.trim()) return `media_provider_error_${status}: ${message.slice(0, 500)}`
  } catch { /* non-JSON response */ }
  return `media_provider_error_${status}`
}
