import { useEffect, useRef, useState } from 'react'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { connect } from '@/services/acp'

const paths = {
  back: 'm14 6-6 6 6 6M8 12h12',
  close: 'm6 6 12 12M6 18 18 6',
  check: 'm5 12 4 4L19 6',
  plus: 'M12 5v14M5 12h14',
  video: 'M4 5h16v14H4zM4 9h16M4 15h16M8 5v14M16 5v14',
  image: 'M4 4h16v16H4zM4 16l5-5 4 4 3-3 4 4M15 8h.01',
  audio: 'M9 17V5l10-2v12M9 8l10-2M9 17c0 2-6 4-6 1s6-4 6-1Zm10-2c0 2-6 4-6 1s6-4 6-1Z',
  text: 'M5 5h14M12 5v14M8 19h8',
  folder: 'M3 7V5h6l2 3h10v12H3z',
  search: 'M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14Zm5 12 6 6',
  play: 'm8 5 11 7-11 7z',
  pause: 'M8 5v14M16 5v14',
  start: 'M5 5v14M19 5 8 12l11 7z',
  end: 'M19 5v14M5 5l11 7-11 7z',
  split: 'M12 3v18M5 6l14 12M5 18l14-12M5 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6Zm0 12a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z',
  delete: 'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7Zm10-3a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z',
  hidden: 'm3 3 18 18M9 5a12 12 0 0 1 13 7 18 18 0 0 1-4 5M6 6a18 18 0 0 0-4 6s4 7 10 7c2 0 3-.5 4-1M10 10a3 3 0 0 0 4 4',
  volume: 'M3 9h4l5-4v14l-5-4H3zM16 8a6 6 0 0 1 0 8M19 5a10 10 0 0 1 0 14',
  muted: 'M3 9h4l5-4v14l-5-4H3zM16 9l6 6M16 15l6-6',
  lock: 'M6 10h12v11H6zM8 10V7a4 4 0 0 1 8 0v3',
  unlock: 'M6 10h12v11H6zM8 10V7a4 4 0 0 1 8 0',
  export: 'M12 15V3M7 8l5-5 5 5M4 14v7h16v-7',
} as const

export function MediaProjectIcon({ name, size = 16 }: { name: keyof typeof paths; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>
}

export function useWorkspaceMediaUrl(sessionId: string, path?: string) {
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    let active = true
    setUrl(undefined)
    if (path) void connect().then(agent => agent.request<{ url: string }>(M.workspaceLink.name, { sessionId, path })).then(result => { if (active) setUrl(result.url) }).catch(() => {})
    return () => { active = false }
  }, [path, sessionId])
  return url
}

export function MediaProjectThumbnail({ sessionId, path, previewUrl, kind }: { sessionId: string; path?: string; previewUrl?: string; kind: 'image' | 'video' | 'audio' | 'folder' }) {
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
    {url && !failed && kind === 'image' && <img src={url} alt="" loading="lazy" draggable={false} onError={() => setFailed(true)} />}
    {url && !failed && kind === 'video' && <video src={url} muted playsInline preload="metadata" onLoadedMetadata={event => { const video = event.currentTarget; if (Number.isFinite(video.duration) && video.duration > 0) video.currentTime = Math.min(.1, video.duration / 2) }} onError={() => setFailed(true)} />}
  </span>
}
