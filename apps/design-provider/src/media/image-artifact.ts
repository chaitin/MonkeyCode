/**
 * [INPUT]: 依赖原始图片字节、媒体安全读取器与 SHA-256，不依赖 sharp。
 * [OUTPUT]: 校验产物检查点并读取匹配的原文件；缺失与被替换分别报告。
 * [POS]: 画布恢复与媒体生成的交接点；验证期间不能要求图片原生能力。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createHash } from 'node:crypto'
import type { ImageArtifactCheckpoint, MediaServiceDeps, MediaSource } from './types.ts'

export function isImageArtifactCheckpoint(value: unknown): value is ImageArtifactCheckpoint {
  if (!value || typeof value !== 'object') return false
  const data = value as Record<string, unknown>
  return typeof data.sourcePath === 'string' && data.sourcePath.length > 0 && data.sourcePath.length <= 2000
    && !/[\\:\x00-\x1f\x7f]/.test(data.sourcePath) && data.sourcePath.split('/').every(part => !!part && part !== '.' && part !== '..')
    && ['image/png', 'image/jpeg', 'image/webp'].includes(String(data.mimeType))
    && Number.isSafeInteger(data.bytes) && (data.bytes as number) > 0 && (data.bytes as number) <= 30 * 1024 * 1024
    && typeof data.sha256 === 'string' && /^[a-f0-9]{64}$/.test(data.sha256)
}

export function imageArtifactCheckpoint(sourcePath: string, image: MediaSource): ImageArtifactCheckpoint {
  return { sourcePath, mimeType: image.mimeType, bytes: image.data.length, sha256: createHash('sha256').update(image.data).digest('hex') }
}

export async function readImageArtifact(deps: MediaServiceDeps, sessionId: string, artifact: ImageArtifactCheckpoint): Promise<MediaSource | undefined> {
  if (!isImageArtifactCheckpoint(artifact)) throw new Error('invalid_media_artifact_checkpoint')
  let source: MediaSource
  try { source = await deps.readSource(sessionId, artifact.sourcePath, { artifact: true }) }
  catch (error) { if (error instanceof Error && error.message === 'media_artifact_missing') return undefined; throw error }
  if (source.mimeType !== artifact.mimeType || source.data.length !== artifact.bytes || createHash('sha256').update(source.data).digest('hex') !== artifact.sha256) throw new Error('media_artifact_changed')
  return source
}
