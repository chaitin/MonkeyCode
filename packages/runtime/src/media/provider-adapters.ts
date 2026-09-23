import { generateAgnesImage, type GeneratedImage } from './agnes.ts'
import { generateGrokImage } from './grok.ts'
import { generateBackendImage } from './backend.ts'
import type { GenerateImageInput, ResolvedMediaModel } from './types.ts'

interface ImageShape {
  ratio: string
  aspect: number
}

interface UpscaleOptions extends ImageShape {
  scale: 2 | 4
  parameters: Record<string, unknown>
}

interface EditOptions extends ImageShape {
  parameters: Record<string, unknown>
}

export interface MediaProviderAdapter {
  generate(config: ResolvedMediaModel, input: GenerateImageInput, fetch?: typeof globalThis.fetch, log?: (line: string) => void): Promise<GeneratedImage>
  upscaleParameters(config: ResolvedMediaModel, options: UpscaleOptions): Record<string, unknown>
  editParameters(config: ResolvedMediaModel, options: EditOptions): Record<string, unknown>
}

const agnes: MediaProviderAdapter = {
  generate: generateAgnesImage,
  upscaleParameters(config, { scale, ratio, parameters }) {
    if (config.model === 'agnes-image-2.0-flash') throw new Error('media_upscale_model_not_supported')
    return { ...parameters, size: `${scale}K`, ratio, input_fidelity: 'high' }
  },
  editParameters(config, { ratio, aspect, parameters }) {
    if (config.model === 'agnes-image-2.0-flash') return { ...parameters, size: aspect > 1.12 ? '1024x768' : aspect < 0.89 ? '768x1024' : '1024x1024', ratio: undefined }
    return { ...parameters, ratio, ...(config.model.startsWith('agnes-image-2') ? { input_fidelity: 'high' } : {}) }
  },
}

const grok: MediaProviderAdapter = {
  generate: generateGrokImage,
  upscaleParameters(_config, { scale, ratio, parameters }) {
    if (scale !== 2) throw new Error('unsupported_media_image_size')
    return { ...parameters, size: '2k', ratio }
  },
  editParameters(_config, { ratio, parameters }) {
    return { ...parameters, ratio }
  },
}

const backend: MediaProviderAdapter = {
  generate: generateBackendImage,
  upscaleParameters(_config, { scale, ratio, parameters }) {
    return { ...parameters, quality: `${scale}K`, aspect_ratio: ratio }
  },
  editParameters(_config, { ratio, parameters }) {
    return { ...parameters, aspect_ratio: ratio }
  },
}

const adapters = new Map<string, MediaProviderAdapter>([
  ['agnes', agnes],
  ['grok', grok],
  ['monkeyai_image', backend],
])

export function mediaProvider(config: ResolvedMediaModel): MediaProviderAdapter {
  const adapter = adapters.get(config.protocol)
  if (!adapter) throw new Error('unsupported_media_protocol')
  return adapter
}
