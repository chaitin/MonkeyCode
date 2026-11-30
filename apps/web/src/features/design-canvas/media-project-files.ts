/**
 * [INPUT]: 读取本地文件名、字节数、媒体元数据及取消信号。
 * [OUTPUT]: 提供素材格式判定、字节校验、元数据探测和内联数据读取；返回稳定的失败原因。
 * [POS]: 工程导入、预览与视频导出共用文件规则。调用方决定如何展示错误。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { MediaProjectSource } from './media-project-sources'

type FileIssue = 'format' | 'size' | 'noDimensions' | 'noDuration' | 'timeout' | 'readError'

export class MediaProjectFileError extends Error {
  readonly reason: FileIssue

  constructor(reason: FileIssue) {
    super(reason)
    this.reason = reason
  }
}

export function projectFileKind(name: string): MediaProjectSource['kind'] | undefined {
  if (/\.(png|jpe?g|webp|gif|svg)$/i.test(name)) return 'image'
  if (/\.(mp4|webm)$/i.test(name)) return 'video'
  if (/\.(mp3|wav|m4a)$/i.test(name)) return 'audio'
  return undefined
}

export interface ProjectFileMetadata { durationMs?: number; width?: number; height?: number }

export function readProjectFileMetadata(url: string, kind: 'video' | 'audio' | 'image', signal: AbortSignal): Promise<ProjectFileMetadata> {
  return new Promise((resolve, reject) => {
    const media = document.createElement(kind === 'image' ? 'img' : kind)
    const cleanup = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', cancelled)
      media.onload = null
      if (kind !== 'image') (media as HTMLMediaElement).onloadedmetadata = null
      media.onerror = null
      media.removeAttribute('src')
      if (kind !== 'image') (media as HTMLMediaElement).load()
    }
    const failed = () => { cleanup(); reject(new MediaProjectFileError(kind === 'image' ? 'noDimensions' : 'noDuration')) }
    const cancelled = () => { cleanup(); reject(new DOMException('已取消', 'AbortError')) }
    const timer = window.setTimeout(() => { cleanup(); reject(new MediaProjectFileError('timeout')) }, 30_000)
    if (kind === 'image') media.onload = () => {
      const image = media as HTMLImageElement
      const result = { width: image.naturalWidth, height: image.naturalHeight }
      if (!(result.width > 0) || !(result.height > 0)) { failed(); return }
      cleanup(); resolve(result)
    }
    else {
      const element = media as HTMLMediaElement
      element.preload = 'metadata'
      element.onloadedmetadata = () => {
        const durationMs = Math.round(element.duration * 1000)
        if (!Number.isFinite(durationMs) || durationMs <= 0) { failed(); return }
        const video = element as HTMLVideoElement
        const result = { durationMs, ...(kind === 'video' && video.videoWidth > 0 && video.videoHeight > 0 ? { width: video.videoWidth, height: video.videoHeight } : {}) }
        cleanup(); resolve(result)
      }
    }
    media.onerror = failed
    signal.addEventListener('abort', cancelled, { once: true })
    if (signal.aborted) { cancelled(); return }
    media.src = url
  })
}

export function readProjectFileDuration(url: string, kind: 'video' | 'audio', signal: AbortSignal): Promise<number> {
  return readProjectFileMetadata(url, kind, signal).then(metadata => metadata.durationMs!)
}

const localMime: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml', mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4' }

/** SVG 与位图都按图片片段使用，素材库保留矢量图形标记。 */
export const isSvgFile = (name: string) => /\.svg$/i.test(name)

export function projectLocalFileMime(file: File): string {
  const mime = localMime[file.name.split('.').at(-1)?.toLowerCase() ?? '']
  if (!mime) throw new MediaProjectFileError('format')
  const limit = mime.startsWith('image/') ? 10 : 30
  if (!file.size || file.size > limit * 1024 * 1024) throw new MediaProjectFileError('size')
  return mime
}

export function readProjectFileDataUrl(file: File, signal: AbortSignal): Promise<string> {
  const mime = projectLocalFileMime(file)
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    const cleanup = () => { signal.removeEventListener('abort', cancelled); reader.onload = null; reader.onerror = null; reader.onabort = null }
    const cancelled = () => { cleanup(); reader.abort(); reject(new DOMException('已取消', 'AbortError')) }
    reader.onload = () => { const result = String(reader.result); cleanup(); resolve(`data:${mime};base64,${result.slice(result.indexOf(',') + 1)}`) }
    reader.onerror = () => { cleanup(); reject(new MediaProjectFileError('readError')) }
    reader.onabort = cancelled
    signal.addEventListener('abort', cancelled, { once: true })
    if (signal.aborted) { cancelled(); return }
    reader.readAsDataURL(file)
  })
}
