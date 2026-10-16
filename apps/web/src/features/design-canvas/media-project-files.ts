import type { MediaProjectSource } from './media-project-sources'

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
    const failed = () => { cleanup(); reject(new Error(kind === 'image' ? '无法读取图片尺寸，请检查文件格式' : '无法读取素材时长，请检查文件格式')) }
    const cancelled = () => { cleanup(); reject(new DOMException('已取消', 'AbortError')) }
    const timer = window.setTimeout(() => { cleanup(); reject(new Error('读取素材超时，请重试')) }, 30_000)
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

/** 图形面板只收 SVG；工程按图片片段使用，但素材库与媒体弹窗要能单独筛出来。 */
export const isSvgFile = (name: string) => /\.svg$/i.test(name)

export function projectLocalFileMime(file: File): string {
  const mime = localMime[file.name.split('.').at(-1)?.toLowerCase() ?? '']
  if (!mime) throw new Error('本地上传支持 PNG、JPG、WebP、GIF、SVG、MP4、WebM、MP3、WAV、M4A')
  const limit = mime.startsWith('image/') ? 10 : 30
  if (!file.size || file.size > limit * 1024 * 1024) throw new Error(`文件不能为空，图片不超过 10 MB，视频和音频不超过 30 MB`)
  return mime
}

export function readProjectFileDataUrl(file: File, signal: AbortSignal): Promise<string> {
  const mime = projectLocalFileMime(file)
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    const cleanup = () => { signal.removeEventListener('abort', cancelled); reader.onload = null; reader.onerror = null; reader.onabort = null }
    const cancelled = () => { cleanup(); reader.abort(); reject(new DOMException('已取消', 'AbortError')) }
    reader.onload = () => { const result = String(reader.result); cleanup(); resolve(`data:${mime};base64,${result.slice(result.indexOf(',') + 1)}`) }
    reader.onerror = () => { cleanup(); reject(new Error('读取本地文件失败')) }
    reader.onabort = cancelled
    signal.addEventListener('abort', cancelled, { once: true })
    if (signal.aborted) { cancelled(); return }
    reader.readAsDataURL(file)
  })
}
