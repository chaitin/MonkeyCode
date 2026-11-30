/**
 * [INPUT]: 接收画布视频元素，以及悬停、移出和手动播放动作。
 * [OUTPUT]: 提供静音悬停预览的启动、停止与手动播放接管。
 * [POS]: 按元素记录待重试播放与原静音状态，让上一次异步播放无法释放下一次预览。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
const hoverPreviewRetries = new WeakMap<HTMLVideoElement, () => void>()
const hoverPreviewStarts = new WeakMap<HTMLVideoElement, object>()

function clearVideoHoverRetry(video: HTMLVideoElement) {
  const retry = hoverPreviewRetries.get(video)
  if (!retry) return
  video.removeEventListener('canplay', retry)
  hoverPreviewRetries.delete(video)
}

function releaseVideoHoverPreview(video: HTMLVideoElement, pause: boolean) {
  const wasMuted = video.dataset.hoverPreviewMuted
  const wasDefaultMuted = video.dataset.hoverPreviewDefaultMuted
  delete video.dataset.hoverPreviewActive
  delete video.dataset.hoverPreviewStarting
  delete video.dataset.hoverPreviewMuted
  delete video.dataset.hoverPreviewDefaultMuted
  hoverPreviewStarts.delete(video)
  clearVideoHoverRetry(video)
  if (pause) video.pause()
  if (wasMuted !== undefined) video.muted = wasMuted === 'true'
  if (wasDefaultMuted !== undefined) video.defaultMuted = wasDefaultMuted === 'true'
}

export function startVideoHoverPreview(video: HTMLVideoElement) {
  if (video.dataset.userPlayback === 'true' || video.dataset.hoverPreviewSuppressed === 'true') return
  if (video.dataset.hoverPreviewMuted === undefined) {
    video.dataset.hoverPreviewMuted = String(video.muted)
    video.dataset.hoverPreviewDefaultMuted = String(video.defaultMuted)
  }
  video.dataset.hoverPreviewActive = 'true'
  video.muted = true
  video.defaultMuted = true
  if (!video.paused || video.dataset.hoverPreviewStarting === 'true') return
  clearVideoHoverRetry(video)
  video.dataset.hoverPreviewStarting = 'true'
  const attempt = {}
  hoverPreviewStarts.set(video, attempt)
  let pending: Promise<void>
  try {
    pending = video.play()
  } catch {
    pending = Promise.reject()
  }
  void pending.catch(() => {
    if (hoverPreviewStarts.get(video) !== attempt || video.dataset.hoverPreviewActive !== 'true') return
    const retry = () => {
      hoverPreviewRetries.delete(video)
      if (video.dataset.hoverPreviewActive === 'true') startVideoHoverPreview(video)
    }
    hoverPreviewRetries.set(video, retry)
    video.addEventListener('canplay', retry, { once: true })
  }).finally(() => {
    // 早先悬停触发的播放失败时，只释放原来的请求。
    if (hoverPreviewStarts.get(video) !== attempt) return
    hoverPreviewStarts.delete(video)
    delete video.dataset.hoverPreviewStarting
  })
}

export function stopVideoHoverPreview(video: HTMLVideoElement) {
  if (video.dataset.userPlayback === 'true') return
  releaseVideoHoverPreview(video, true)
}

// 手动播放接管前先释放静音悬停预览。
export function handoffVideoHoverPreview(video: HTMLVideoElement) {
  video.dataset.userPlayback = 'true'
  if (video.dataset.hoverPreviewActive !== 'true' && video.dataset.hoverPreviewStarting !== 'true') return
  video.dataset.hoverHandoff = 'true'
  releaseVideoHoverPreview(video, true)
}
