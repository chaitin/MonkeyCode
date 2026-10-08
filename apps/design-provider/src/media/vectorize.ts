import { ColorMode, Hierarchical, OptimizePreset, PathSimplifyMode, optimize, vectorize } from '@neplex/vectorizer'
import sharp from 'sharp'
import type { MediaSource } from './types.ts'

export type VectorizeMode = 'color' | 'binary'
export type VectorizeDetail = 'simple' | 'balanced' | 'detailed'

const DETAIL = {
  simple: { colorPrecision: 4, filterSpeckle: 12, layerDifference: 32, lengthThreshold: 8, pathPrecision: 2 },
  balanced: { colorPrecision: 6, filterSpeckle: 6, layerDifference: 16, lengthThreshold: 5, pathPrecision: 3 },
  detailed: { colorPrecision: 8, filterSpeckle: 3, layerDifference: 8, lengthThreshold: 3, pathPrecision: 4 },
} as const

/** VTracer produces real paths; it never wraps the source bitmap in an SVG image element. */
export async function vectorizeImage(source: MediaSource, mode: VectorizeMode, detail: VectorizeDetail): Promise<{ data: Buffer; width: number; height: number; pathCount: number }> {
  let normalized: Buffer, width: number, height: number
  try {
    const image = sharp(source.data, { limitInputPixels: 16_000_000 }).rotate()
    const metadata = await image.metadata()
    if (!metadata.width || !metadata.height || !['png', 'jpeg', 'webp'].includes(metadata.format ?? '')) throw new Error()
    const scale = Math.min(1, 2048 / Math.max(metadata.width, metadata.height))
    width = Math.max(1, Math.round(metadata.width * scale))
    height = Math.max(1, Math.round(metadata.height * scale))
    normalized = await image.resize(width, height, { fit: 'fill' }).png().toBuffer()
  } catch { throw new Error('invalid_media_vectorize_image') }

  const preset = DETAIL[detail]
  const raw = await vectorize(normalized, {
    colorMode: mode === 'binary' ? ColorMode.Binary : ColorMode.Color,
    hierarchical: Hierarchical.Stacked,
    mode: PathSimplifyMode.Spline,
    cornerThreshold: 60,
    spliceThreshold: 45,
    maxIterations: 10,
    smallCircle: 4,
    keyingThreshold: 0.2,
    ...preset,
  })
  const svg = await optimize(raw, { preset: OptimizePreset.Safe, multipass: true, multipassIterations: 3 })
  const pathCount = (svg.match(/<path\b/gu) ?? []).length
  if (!/^\s*(?:<\?xml[^>]*>\s*)?<svg\b/u.test(svg) || /<(?:image|script|foreignObject)\b/iu.test(svg) || !pathCount || pathCount > 10_000 || Buffer.byteLength(svg) > 10 * 1024 * 1024) throw new Error('media_vectorization_failed')
  return { data: Buffer.from(svg), width, height, pathCount }
}
