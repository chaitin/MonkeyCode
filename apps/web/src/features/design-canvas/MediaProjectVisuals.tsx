/**
 * [INPUT]: 依赖文件协调器、媒体元素、窗口词表和可见性观测。
 * [OUTPUT]: 提供工程图标、试听、缩略图及媒体地址 hook。
 * [POS]: 工程与视频容器共用视图；本机链接短期缓存，远程代理随消费者释放。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { connect } from '@/services/acp'
import { clientFiles } from '@/services/acp/files'

const paths = {
  back: 'm14 6-6 6 6 6M8 12h12',
  close: 'm6 6 12 12M6 18 18 6',
  check: 'm5 12 4 4L19 6',
  save: 'M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h12l4 4v12a2 2 0 0 1-2 2ZM7 3v6h10V3M7 21v-8h10v8',
  plus: 'M12 5v14M5 12h14',
  video: 'M4 5h16v14H4zM4 9h16M4 15h16M8 5v14M16 5v14',
  videoTrack: 'M4 4h16v16H4zM8 4v16M16 4v16M4 8h4M16 8h4M4 12h4M16 12h4M4 16h4M16 16h4',
  image: 'M4 4h16v16H4zM4 16l5-5 4 4 3-3 4 4M15 8h.01',
  audio: 'M9 17V5l10-2v12M9 8l10-2M9 17c0 2-6 4-6 1s6-4 6-1Zm10-2c0 2-6 4-6 1s6-4 6-1Z',
  audioTrack: 'M9 18V5l12-2v13M9 18c0 1.7-1.8 3-4 3s-4-1.3-4-3 1.8-3 4-3 4 1.3 4 3Zm12-2c0 1.7-1.8 3-4 3s-4-1.3-4-3 1.8-3 4-3 4 1.3 4 3Z',
  text: 'M5 5h14M12 5v14M8 19h8',
  textTrack: 'M5 5h14M12 5v14M8 19h8',
  folder: 'M3 7V5h6l2 3h10v12H3z',
  search: 'M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14Zm5 12 6 6',
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  list: 'M4 6h16M4 12h16M4 18h16',
  play: 'm8 5 11 7-11 7z',
  pause: 'M8 5v14M16 5v14',
  start: 'M5 5v14M19 5 8 12l11 7z',
  end: 'M19 5v14M5 5l11 7-11 7z',
  split: 'M12 3v18M5 6l14 12M5 18l14-12M5 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6Zm0 12a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z',
  sliders: 'M6 4v16M12 4v16M18 4v16M4 9h4M10 15h4M16 7h4',
  move: 'M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3',
  palette: 'M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 1.5-3.3 1 1 0 0 1 .7-1.7H17a4 4 0 0 0 4-4 9 9 0 0 0-9-9ZM7 9h.01M10 6h.01M15 6h.01M18 10h.01',
  sparkles: 'm12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5L12 3ZM20 2v4M18 4h4',
  speed: 'M4 17a9 9 0 1 1 16 0M12 12l5-5M5 13h1M7 7l1 1M12 4v1M18 13h1',
  rectangle: 'M4 4h16v16H4z',
  ellipse: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0',
  polygon: 'm12 3 9 7-3 11H6L3 10l9-7z',
  pen: 'm16 3 5 5L8 21H3v-5L16 3ZM13 6l5 5',
  transition: 'M3 7h3c6 0 6 10 12 10h3M18 14l3 3-3 3M3 17h3c6 0 6-10 12-10h3M18 4l3 3-3 3',
  'align-left': 'M5 5h14M5 10h10M5 15h14M5 20h8',
  'align-center': 'M4 5h16M7 10h10M4 15h16M7 20h10',
  'align-right': 'M5 5h14M9 10h10M5 15h14M11 20h8',
  delete: 'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7Zm10-3a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z',
  hidden: 'm3 3 18 18M9 5a12 12 0 0 1 13 7 18 18 0 0 1-4 5M6 6a18 18 0 0 0-4 6s4 7 10 7c2 0 3-.5 4-1M10 10a3 3 0 0 0 4 4',
  volume: 'M3 9h4l5-4v14l-5-4H3zM16 8a6 6 0 0 1 0 8M19 5a10 10 0 0 1 0 14',
  muted: 'M3 9h4l5-4v14l-5-4H3zM16 9l6 6M16 15l6-6',
  lock: 'M6 10h12v11H6zM8 10V7a4 4 0 0 1 8 0v3',
  unlock: 'M6 10h12v11H6zM8 10V7a4 4 0 0 1 8 0',
  export: 'M12 15V3M7 8l5-5 5 5M4 14v7h16v-7',
  download: 'M12 3v12M7 10l5 5 5-5M4 14v7h16v-7',
  chevronRight: 'm9 6 6 6-6 6',
  file: 'M6 3h8l4 4v14H6zM14 3v5h5M9 13h6M9 17h6',
  import: 'M12 3v12M7 10l5 5 5-5M4 14v7h16v-7',
  undo: 'M4 9h11a6 6 0 0 1 0 12h-5M4 9l5-4M4 9l5 4',
  redo: 'M20 9H9a6 6 0 0 0 0 12h5M20 9l-5-4M20 9l-5 4',
  layers: 'm12 3 9 5-9 5-9-5 9-5ZM3 12.5l9 5 9-5M3 16.5l9 5 9-5',
  caption: 'M4 5h16v14H4zM7.5 11a2.5 2.5 0 1 0 0 5h1.5M15.5 11a2.5 2.5 0 1 0 0 5h1.5',
  keyboard: 'M3 6h18v12H3zM7 10h.01M10 10h.01M13 10h.01M16 10h.01M7 14h10',
  snap: 'M6 4v16M18 4v16M12 7v10M9 9.5 12 7l3 2.5M9 14.5 12 17l3-2.5',
  magnet: 'm6 15-4-4 6.75-6.77a7.79 7.79 0 0 1 11 11L13 22l-4-4 6.39-6.36a2.14 2.14 0 0 0-3-3L6 15M5 8l4 4M12 15l4 4',
  tracksLarge: 'M8 4h8a4 4 0 0 1 4 4v8a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4V8a4 4 0 0 1 4-4ZM4 12h16',
  tracksCompact: 'M8 4h8a4 4 0 0 1 4 4v8a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4V8a4 4 0 0 1 4-4ZM4 9.33h16M4 14.67h16',
  zoomIn: 'M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14Zm5 12 6 6M10 7v6M7 10h6',
  zoomOut: 'M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14Zm5 12 6 6M7 10h6',
  fullscreen: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  fullscreenExit: 'M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5',
} as const

export function MediaProjectIcon({ name, size = 16 }: { name: keyof typeof paths; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>
}

/** 限时地址按会话与路径缓存 1 小时：播放时片段反复挂载、缩略图重复出现都不再重复走一次 IPC。 */
const MEDIA_LINK_TTL_MS = 60 * 60_000
const mediaLinks = new Map<string, { at: number; url: Promise<string | undefined> }>()

export async function workspaceMediaLink(sessionId: string, path: string) {
  const agent = await connect()
  if (clientFiles.isRemote()) return clientFiles.resourceUrl(agent, { sessionId, path })
  const key = `${sessionId}\0${path}`
  const cached = mediaLinks.get(key)
  if (cached && Date.now() - cached.at < MEDIA_LINK_TTL_MS) return cached.url
  const url = clientFiles.resourceUrl(agent, { sessionId, path })
    // 失败不进缓存，素材恢复后还能重新取地址。
    .catch(() => { mediaLinks.delete(key); return undefined })
  mediaLinks.set(key, { at: Date.now(), url })
  return url
}

export function useWorkspaceMediaUrl(sessionId: string, path?: string) {
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    let active = true, resourceUrl: string | undefined
    setUrl(undefined)
    if (!path) return
    void workspaceMediaLink(sessionId, path).then(value => {
      if (active) { resourceUrl = value; setUrl(value) }
      else if (value) clientFiles.releaseResource(value)
    }).catch(() => { if (active) setUrl(undefined) })
    return () => { active = false; if (resourceUrl) clientFiles.releaseResource(resourceUrl) }
  }, [path, sessionId])
  return url
}

/**
 * 素材试听/预览：点击才开始取限时地址，音频出声、视频出画面，播放中回填封面底边进度。
 * 一次只播一个由调用方决定（active 只在当前卡片上为真）；卡片滚出素材库或被隐藏、播完、失败都自动收工。
 */
export function MediaProjectAudition({ sessionId, path, kind, title, active, onToggle }: { sessionId: string; path: string; kind: 'video' | 'audio'; title: string; active: boolean; onToggle(): void }) {
  const play = useRef<HTMLButtonElement>(null)
  const media = useRef<HTMLMediaElement>(null)
  const url = useWorkspaceMediaUrl(sessionId, active ? path : undefined)
  const [progress, setProgress] = useState(0)
  useEffect(() => {
    const element = media.current
    if (!active || !element) return
    element.currentTime = 0
    // 被浏览器拒绝自动播放时退回未播放态，按钮不会卡在暂停图标上。
    void element.play().catch(() => onToggle())
  }, [active, url])
  // 卡片不可见（滚出素材库、素材库被隐藏）就停下来，声音不会跟着跑到看不见的地方。
  useEffect(() => {
    const element = play.current
    if (!active || typeof IntersectionObserver === 'undefined' || !element) return
    const observer = new IntersectionObserver(entries => { if (!entries.some(entry => entry.isIntersecting)) onToggle() })
    observer.observe(element)
    return () => observer.disconnect()
  }, [active, onToggle])
  useEffect(() => { if (!active) setProgress(0) }, [active])
  const track = (element: HTMLMediaElement) => setProgress(element.duration ? Math.min(1, element.currentTime / element.duration) : 0)
  const { t } = useTranslation()
  const label = t(kind === 'audio' ? 'mediaTimeline.assets.listen' : 'mediaTimeline.assets.preview', { name: title })
  const stop = t(kind === 'audio' ? 'mediaTimeline.assets.stopListen' : 'mediaTimeline.assets.stopPreview', { name: title })
  return <>
    <button ref={play} type="button" className="media-project-source-play" aria-label={label} aria-pressed={active} data-tooltip={active ? stop : label} onClick={event => { event.stopPropagation(); onToggle() }}><MediaProjectIcon name={active ? 'pause' : 'play'} size={12} /></button>
    {active && <i className="media-project-source-progress" aria-hidden="true" style={{ width: `${progress * 100}%` }} />}
    {active && url && (kind === 'audio'
      ? <audio ref={media as RefObject<HTMLAudioElement>} src={url} autoPlay onTimeUpdate={event => track(event.currentTarget)} onEnded={onToggle} />
      : <video ref={media as RefObject<HTMLVideoElement>} className="media-project-source-preview" src={url} autoPlay playsInline onTimeUpdate={event => track(event.currentTarget)} onEnded={onToggle} />)}
  </>
}

export function MediaProjectThumbnail({ sessionId, path, previewUrl, kind, onSize }: { sessionId: string; path?: string; previewUrl?: string; kind: 'image' | 'video' | 'audio' | 'folder'; onSize?(width: number, height: number): void }) {
  const host = useRef<HTMLSpanElement>(null)
  const [visible, setVisible] = useState(typeof IntersectionObserver === 'undefined')
  useEffect(() => {
    if (!host.current || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) { setVisible(true); observer.disconnect() } }, { rootMargin: '100px' })
    observer.observe(host.current)
    return () => observer.disconnect()
  }, [])
  const workspaceUrl = useWorkspaceMediaUrl(sessionId, previewUrl || !visible || kind === 'audio' || kind === 'folder' ? undefined : path)
  const url = visible ? previewUrl ?? workspaceUrl : undefined
  const [failed, setFailed] = useState(false)
  useEffect(() => setFailed(false), [url])
  return <span ref={host} className={`media-project-thumbnail is-${kind}`} aria-hidden="true">
    {kind === 'audio' ? <span className="media-project-thumbnail-wave">{Array.from({ length: 26 }, (_, index) => <i key={index} style={{ height: `${20 + Math.abs(Math.sin(index * 1.7)) * 65}%` }} />)}</span> : <MediaProjectIcon name={kind} size={24} />}
    {url && !failed && kind === 'image' && <img src={url} alt="" loading="lazy" draggable={false} onLoad={event => { const image = event.currentTarget; if (image.naturalWidth && image.naturalHeight) onSize?.(image.naturalWidth, image.naturalHeight) }} onError={() => setFailed(true)} />}
    {url && !failed && kind === 'video' && <video src={url} muted playsInline preload="metadata" onLoadedMetadata={event => { const video = event.currentTarget; if (Number.isFinite(video.duration) && video.duration > 0) video.currentTime = Math.min(.1, video.duration / 2) }} onError={() => setFailed(true)} />}
  </span>
}
