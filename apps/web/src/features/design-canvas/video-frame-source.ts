/**
 * [INPUT]: 只依赖 DOM 与媒体元素事件，不引入界面依赖。
 * [OUTPUT]: 导出 clamp、openFrameSource、seekFrameSource、releaseFrameSource 与 captureVideoFrames。
 * [POS]: design-canvas 的取帧底座：视频工具的单帧截取与媒体工程时间轴的胶片条共用同一套解码会话与超时约定。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

/**
 * 等一个媒体事件。只等事件或错误会在连接停住时永远挂起（既不报错也不推进），
 * 所以加超时兜底；元数据、解码、定位三处等待共用，收尾方式一致。
 */
function waitForMedia(video: HTMLVideoElement, event: 'onloadedmetadata' | 'onloadeddata' | 'onseeked', start?: () => void, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    let timer = 0
    const finish = (settle: () => void) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancelled)
      video[event] = null
      video.onerror = null
      settle()
    }
    const failed = (message: string) => finish(() => { reject(new Error(message)) })
    const cancelled = () => finish(() => { reject(new DOMException('已取消取帧', 'AbortError')) })
    // 片段被删除或换排帧计划后没人再看这条胶片条，等待要能立刻收工，不留 30s 的兜底定时器。
    if (signal?.aborted) { cancelled(); return }
    timer = window.setTimeout(() => failed('取帧超时，请重试'), 30_000)
    signal?.addEventListener('abort', cancelled, { once: true })
    video[event] = () => { finish(resolve) }
    video.onerror = () => failed('无法读取视频画面，请重试')
    start?.()
  })
}

/** 取帧要读像素：先声明 crossOrigin 再加载，画面才不会污染画布。 */
export async function openFrameSource(url: string, signal?: AbortSignal) {
  const video = document.createElement('video')
  video.crossOrigin = 'anonymous'
  video.muted = true
  video.preload = 'auto'
  try {
    await waitForMedia(video, 'onloadedmetadata', () => { video.src = url }, signal)
    return video
  } catch (error) { releaseFrameSource(video); throw error }
}

export function releaseFrameSource(video: HTMLVideoElement) {
  video.removeAttribute('src')
  video.load()
}

/**
 * 定位到目标时间。同一位置再 seek 未必回调 seeked（首帧尤其如此），
 * 所以数据已解码就直接用当前画面，否则等首帧解码完成。
 */
export async function seekFrameSource(video: HTMLVideoElement, seconds: number, signal?: AbortSignal) {
  if (Math.abs(video.currentTime - seconds) <= 0.001) {
    if (video.readyState < 2) await waitForMedia(video, 'onloadeddata', undefined, signal)
    return
  }
  await waitForMedia(video, 'onseeked', () => { video.currentTime = seconds }, signal)
}

export interface VideoFrameStripOptions {
  /** 帧图长边上限：胶片条只是缩略图，够看清画面即可。 */
  maxEdge?: number
  quality?: number
  /** 普通缩略图保留50ms余量；正式剪辑尾帧仅退1ms，不能落到出点之后。 */
  endPaddingMs?: number
  /** 正式验收不把过短/未知时长的素材静默夹到文件末尾。 */
  strictTime?: boolean
  /** 每取到一帧就回调一次，调用方可以边取边铺，不必等整条取完。 */
  onFrame?(index: number, dataUrl: string): void
  signal?: AbortSignal
}

/**
 * 在同一段解码会话里按给定时间点连取多帧。整帧等比缩小、不裁切，
 * 显示层用 object-fit 决定怎么裁，取帧这边不替它做决定。
 * 时间越界取最后一帧而不是报错，短素材上的尾帧因此不会变成空白。
 */
export async function captureVideoFrames(url: string, timesMs: number[], options: VideoFrameStripOptions = {}): Promise<void> {
  if (!url || !timesMs.length || typeof document === 'undefined') return
  const { maxEdge = 160, quality = .72, endPaddingMs = 50, strictTime = false, onFrame, signal } = options
  const video = await openFrameSource(url, signal)
  try {
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d')
    const duration = Number.isFinite(video.duration) ? video.duration : 0
    for (const [index, timeMs] of timesMs.entries()) {
      if (signal?.aborted) return
      const seconds = Math.max(0, timeMs) / 1000
      if (strictTime && (duration <= 0 || seconds > duration)) throw new Error('实际视频短于剪辑区间或时长不可核验，不能用文件末帧代替计划出点')
      await seekFrameSource(video, duration > 0 ? clamp(seconds, 0, Math.max(0, duration - Math.max(1, endPaddingMs) / 1000)) : seconds, signal)
      const width = video.videoWidth
      const height = video.videoHeight
      // 画面还没解出来（尺寸为 0）说明这一帧读不到，继续往下取只会一直拿到黑帧。
      if (!context || !width || !height) return
      const scale = Math.min(1, maxEdge / Math.max(width, height))
      canvas.width = Math.max(1, Math.round(width * scale))
      canvas.height = Math.max(1, Math.round(height * scale))
      context.drawImage(video, 0, 0, canvas.width, canvas.height)
      onFrame?.(index, canvas.toDataURL('image/jpeg', quality))
    }
  } finally { releaseFrameSource(video) }
}
