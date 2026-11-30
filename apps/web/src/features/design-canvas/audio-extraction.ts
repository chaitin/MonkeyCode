/**
 * [INPUT]: 读取源视频、片段毫秒区间与创建语言的产物名称。未传名称时沿用简中词表。
 * [OUTPUT]: 提供 extractAudioFromVideo、产物类型与文件命名，返回 WAV、无声视频和时长。
 * [POS]: 画布音视频分离入口，将毫秒换算为秒，收到两份产物或失败后关闭 Worker，错误由通知按当前窗口语言展示。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { videoEditZh } from '../../shared/i18n/locales/video-edit.ts'
import type { VideoContainerMime } from './media-container.ts'

export interface ExtractedMedia {
  audioFile: File
  videoFile: File
  durationMs: number
}

export type AudioExtractionResponse =
  | { audioBuffer: ArrayBuffer; videoBuffer: ArrayBuffer; videoMime: VideoContainerMime; durationMs: number }
  | { error: string; detail?: string }

type ExtractionNames = typeof videoEditZh.extraction.names

function outputName(title: string | undefined, fallback: string, suffix: string, extension: string): string {
  const source = title?.trim().replace(/\.[a-z0-9]{2,8}$/i, '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_') || fallback
  const ending = '-' + suffix + '.' + extension
  // 导入接口按 UTF-16 限制文件名长度。保留类型后缀和扩展名，截断时不拆开代理对。
  const stem = source.slice(0, 255 - ending.length).replace(/[\uD800-\uDBFF]$/, '')
  return stem + ending
}

export function extractedAudioName(videoTitle?: string, names = videoEditZh.extraction.names): string {
  return outputName(videoTitle, names.video, names.audio, 'wav')
}

export function silentVideoName(videoTitle?: string, mimeType: VideoContainerMime = 'video/mp4', names = videoEditZh.extraction.names): string {
  return outputName(videoTitle, names.video, names.silent, mimeType === 'video/webm' ? 'webm' : 'mp4')
}

export function extractAudioFromVideo(blob: Blob, options: { name?: string; names?: ExtractionNames; startMs?: number; endMs?: number } = {}): Promise<ExtractedMedia> {
  return new Promise((resolve, reject) => {
    let worker: Worker
    try {
      worker = new Worker(new URL('./audio-extraction.worker.ts', import.meta.url), { type: 'module' })
    } catch (cause) {
      reject(new Error('canvas_extract_start', { cause }))
      return
    }
    worker.onerror = worker.onmessageerror = () => {
      worker.terminate()
      reject(new Error('canvas_extract_start'))
    }
    worker.onmessage = (event: MessageEvent<AudioExtractionResponse>) => {
      worker.terminate()
      if ('error' in event.data) {
        reject(new Error(event.data.error, { cause: event.data.detail }))
        return
      }
      const { audioBuffer, videoBuffer, videoMime, durationMs } = event.data
      if (!audioBuffer?.byteLength || !Number.isFinite(durationMs) || durationMs <= 0) {
        reject(new Error('canvas_extract_no_samples'))
        return
      }
      if (!videoBuffer?.byteLength || !videoMime) {
        reject(new Error('canvas_extract_silent'))
        return
      }
      resolve({
        audioFile: new File([audioBuffer], extractedAudioName(options.name, options.names), { type: 'audio/wav' }),
        videoFile: new File([videoBuffer], silentVideoName(options.name, videoMime, options.names), { type: videoMime }),
        durationMs,
      })
    }
    worker.postMessage({
      blob,
      ...(options.startMs === undefined ? {} : { startSeconds: options.startMs / 1000 }),
      ...(options.endMs === undefined ? {} : { endSeconds: options.endMs / 1000 }),
    })
  })
}
