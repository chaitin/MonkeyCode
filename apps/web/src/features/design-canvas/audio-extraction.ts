export interface ExtractedMedia {
  audioFile: File
  videoFile: File
  durationMs: number
}

interface WorkerResponse {
  audioBuffer?: ArrayBuffer
  videoBuffer?: ArrayBuffer
  videoMime?: 'video/mp4' | 'video/webm'
  durationMs?: number
  error?: string
}

function extractedBaseName(videoTitle?: string): string {
  return (videoTitle?.trim() || '视频').replace(/\.[a-z0-9]{2,8}$/i, '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
}

export function extractedAudioName(videoTitle?: string): string {
  return `${extractedBaseName(videoTitle)}-音频.wav`
}

export function silentVideoName(videoTitle?: string, mimeType: 'video/mp4' | 'video/webm' = 'video/mp4'): string {
  return `${extractedBaseName(videoTitle)}-无声.${mimeType === 'video/webm' ? 'webm' : 'mp4'}`
}

export function extractAudioFromVideo(blob: Blob, options: { name?: string; startMs?: number; endMs?: number } = {}): Promise<ExtractedMedia> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./audio-extraction.worker.ts', import.meta.url), { type: 'module' })
    const finish = () => worker.terminate()
    worker.onerror = () => {
      finish()
      reject(new Error('无法启动本地音视频分离'))
    }
    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      finish()
      const { audioBuffer, videoBuffer, videoMime, durationMs, error } = event.data
      if (error || !audioBuffer || !videoBuffer || !videoMime || !durationMs) {
        reject(new Error(error || '音视频分离没有生成结果'))
        return
      }
      resolve({
        audioFile: new File([audioBuffer], extractedAudioName(options.name), { type: 'audio/wav' }),
        videoFile: new File([videoBuffer], silentVideoName(options.name, videoMime), { type: videoMime }),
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
