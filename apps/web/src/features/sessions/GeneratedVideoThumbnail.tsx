/**
 * [INPUT]: 已验证的生成视频路径与来源会话。
 * [OUTPUT]: 按需获取首帧静态缩略图，完成、失败或卸载时释放视频解码器和文件地址。
 * [POS]: 多视频缩略图，不播放声音，不保留整文件字节或长期驻留的播放器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import { releaseWorkspaceVideoUrl, workspaceVideoUrl } from '@/shared/workspace-video'

export function GeneratedVideoThumbnail({ sessionId, path }: { sessionId: string; path: string }) {
  const [image, setImage] = useState('')
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const abort = new AbortController()
    const video = document.createElement('video')
    let url: string | undefined
    const release = () => {
      clearTimeout(timer)
      video.onloadeddata = null
      video.onerror = null
      video.removeAttribute('src')
      video.load()
      if (url) { releaseWorkspaceVideoUrl(url); url = undefined }
    }
    const timer = setTimeout(() => { abort.abort(); setFailed(true); release() }, 30_000)
    video.crossOrigin = 'anonymous'
    video.muted = true
    video.preload = 'auto'
    video.onloadeddata = () => {
      try {
        const canvas = document.createElement('canvas')
        const scale = Math.min(1, 160 / Math.max(video.videoWidth, video.videoHeight))
        canvas.width = Math.max(1, Math.round(video.videoWidth * scale))
        canvas.height = Math.max(1, Math.round(video.videoHeight * scale))
        const context = canvas.getContext('2d')
        if (!context || !video.videoWidth || !video.videoHeight) throw new Error('video_frame_unavailable')
        context.drawImage(video, 0, 0, canvas.width, canvas.height)
        setImage(canvas.toDataURL('image/jpeg', .72))
      } catch { setFailed(true) }
      finally { release() }
    }
    video.onerror = () => { setFailed(true); release() }
    void workspaceVideoUrl(sessionId, path, abort.signal).then(source => {
      url = source
      if (abort.signal.aborted) { release(); return }
      video.src = source
    }).catch(() => { if (!abort.signal.aborted) setFailed(true); release() })
    return () => { abort.abort(); release() }
  }, [sessionId, path])
  return <>
    {image ? <img src={image} alt="" /> : <span className="message-generated-image-thumbnail-placeholder" aria-hidden="true">{failed ? '!' : '…'}</span>}
    <svg className="message-generated-video-thumbnail-play" viewBox="0 0 16 16" aria-hidden="true"><path d="m5 3 8 5-8 5z" fill="currentColor" /></svg>
  </>
}
