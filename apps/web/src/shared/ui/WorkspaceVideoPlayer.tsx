/**
 * [INPUT]: 来源会话的视频路径、尺寸和激活状态。
 * [OUTPUT]: 按真实比例同步外框与画面尺寸，生成视频在画面右下角下载，提供懒加载、前台视频互斥且不受自动预览干扰、离屏释放、缓冲超时、续签恢复及流式下载反馈。
 * [POS]: 对话与文件视频共用的媒体生命周期；不持有整文件字节。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import type { DeviceFileRef } from '@monkeyai/protocol'
import { useTranslation } from 'react-i18next'
import { downloadWorkspaceVideo, releaseWorkspaceVideoUrl, videoErrorKey, workspaceVideoUrl } from '@/shared/workspace-video'
import { GeneratedVideoControls } from './GeneratedVideoControls'
import './message-video.css'

type Snapshot = { time: number; rate: number; volume: number; muted: boolean; resume: boolean }
const initial = (): Snapshot => ({ time: 0, rate: 1, volume: 1, muted: false, resume: false })

export function WorkspaceVideoPlayer({ sessionId, path, fileRef, width, height, durationMs, active = true, lazy = true, generated = false }: {
  sessionId: string; path: string; fileRef?: DeviceFileRef; width?: number; height?: number; durationMs?: number; active?: boolean; lazy?: boolean; generated?: boolean
}) {
  const { t } = useTranslation()
  const [element, setElement] = useState<HTMLElement | null>(null)
  const [near, setNear] = useState(!lazy || typeof IntersectionObserver === 'undefined')
  const [source, setSource] = useState<{ url: string; revision: number }>()
  const [attempt, setAttempt] = useState(0)
  const [error, setError] = useState('')
  const [waiting, setWaiting] = useState(true)
  const [released, setReleased] = useState(false)
  const [pinRevision, setPinRevision] = useState(0)
  const [ratio, setRatio] = useState(width && height ? width / height : 16 / 9)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [performanceWarning, setPerformanceWarning] = useState(false)
  const media = useRef<HTMLVideoElement | null>(null)
  const snapshot = useRef(initial())
  const automaticRetries = useRef(0)
  const fingerprint = useRef<string | null>(null)
  const download = useRef<AbortController | null>(null)
  const bufferTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const retry = () => { automaticRetries.current = 0; setSource(undefined); setError(''); setWaiting(true); setReleased(false); setAttempt(value => value + 1) }

  useEffect(() => {
    if (!element || !lazy || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) if (entry.target === element) setNear(entry.isIntersecting)
    }, { rootMargin: '200px' })
    observer.observe(element)
    return () => observer.disconnect()
  }, [element, lazy])

  useEffect(() => {
    if (!element) return
    const pinned = () => document.pictureInPictureElement === media.current || Boolean(document.fullscreenElement?.contains(media.current))
    const pause = () => { if (!pinned()) { snapshot.current.resume = false; media.current?.pause() } }
    let visible = true
    const observer = typeof IntersectionObserver === 'undefined' ? undefined : new IntersectionObserver(entries => {
      visible = entries.some(entry => entry.isIntersecting)
      if (!visible) pause()
    })
    observer?.observe(element)
    const visibility = () => { if (document.hidden) pause() }
    const pinChanged = () => { setPinRevision(value => value + 1); if (!visible || document.hidden) pause() }
    const current = media.current
    current?.addEventListener('enterpictureinpicture', pinChanged)
    current?.addEventListener('leavepictureinpicture', pinChanged)
    document.addEventListener('fullscreenchange', pinChanged)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      observer?.disconnect(); document.removeEventListener('visibilitychange', visibility); document.removeEventListener('fullscreenchange', pinChanged)
      current?.removeEventListener('enterpictureinpicture', pinChanged); current?.removeEventListener('leavepictureinpicture', pinChanged)
    }
  }, [element, source])

  useEffect(() => {
    if (near && active) { setReleased(false); return }
    const timer = setTimeout(() => {
      const current = media.current
      if (current && (document.pictureInPictureElement === current || document.fullscreenElement?.contains(current))) return
      setReleased(true)
    }, active ? 15_000 : 0)
    return () => clearTimeout(timer)
  }, [near, active, pinRevision])

  const shouldLoad = active && !released && (near || Boolean(source))
  useEffect(() => {
    if (!shouldLoad) { setSource(undefined); return }
    const abort = new AbortController()
    let ownedUrl: string | undefined
    let finished = false
    const timer = setTimeout(() => { abort.abort(new Error('video_timeout')) }, 30_000)
    setError(''); setWaiting(true); setSource(undefined)
    void (async () => {
      ownedUrl = await workspaceVideoUrl(sessionId, path, abort.signal, fileRef)
      abort.signal.throwIfAborted()
      const response = await fetch(ownedUrl, { method: 'HEAD', signal: abort.signal, credentials: 'omit', cache: 'no-store' })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const next = response.headers.get('ETag')
      if (fingerprint.current && next && fingerprint.current !== next) {
        snapshot.current = initial(); fingerprint.current = next
        throw new Error('file_changed')
      }
      fingerprint.current = next
      abort.signal.throwIfAborted()
      setSource({ url: ownedUrl, revision: attempt })
    })().catch(reason => {
      if (!finished && (!abort.signal.aborted || abort.signal.reason?.message === 'video_timeout')) {
        setError(videoErrorKey(abort.signal.aborted ? abort.signal.reason : reason)); setWaiting(false)
      }
    }).finally(() => clearTimeout(timer))
    return () => { finished = true; clearTimeout(timer); abort.abort(); if (ownedUrl) releaseWorkspaceVideoUrl(ownedUrl) }
  }, [sessionId, path, fileRef, shouldLoad, attempt])

  useEffect(() => {
    const current = media.current
    if (!current || !source || error || !active || released) return
    let disposed = false
    const capture = (resume = !current.paused && !current.ended) => {
      snapshot.current = { time: current.currentTime, rate: current.playbackRate, volume: current.volume, muted: current.muted, resume }
    }
    const clearWaiting = () => { clearTimeout(bufferTimer.current); setWaiting(false) }
    const recover = (key = 'video.unavailable') => {
      capture(snapshot.current.resume || !current.paused)
      clearWaiting()
      if (automaticRetries.current++ === 0 && !['video.unsupported', 'video.missing', 'video.tooLarge', 'video.denied'].includes(key)) {
        setAttempt(value => value + 1)
      } else setError(key)
    }
    const startWaiting = () => {
      clearTimeout(bufferTimer.current); setWaiting(true)
      bufferTimer.current = setTimeout(() => recover('video.timeout'), 30_000)
    }
    const metadata = () => {
      if (current.videoWidth && current.videoHeight) setRatio(current.videoWidth / current.videoHeight)
      const saved = snapshot.current
      current.playbackRate = saved.rate; current.volume = saved.volume; current.muted = saved.muted
      if (saved.time > 0) current.currentTime = Number.isFinite(current.duration) ? Math.min(saved.time, Math.max(0, current.duration - 0.01)) : saved.time
      clearWaiting()
    }
    const ready = () => {
      clearWaiting()
      if (snapshot.current.resume && current.paused) {
        snapshot.current.resume = false
        void current.play().catch(() => { if (!disposed) setError('video.playBlocked') })
      }
    }
    const onPlay = () => { snapshot.current.resume = true; if (current.readyState < 3) startWaiting() }
    const onPause = () => { if (!current.error) snapshot.current.resume = false; clearWaiting() }
    const otherPlay = (event: Event) => {
      const other = event.target as HTMLVideoElement | null
      if (other === current || other?.tagName !== 'VIDEO') return
      // 壁纸和悬停预览不参与用户播放器之间的互斥。
      if (other.dataset.userPlayback !== 'true' && (other.dataset.hoverPreviewActive === 'true' || other.dataset.hoverPreviewStarting === 'true' || other.autoplay && other.muted)) return
      snapshot.current.resume = false; current.pause()
    }
    let diagnostics: AbortController | undefined
    let diagnosticTimer: ReturnType<typeof setTimeout> | undefined
    const failed = () => {
      if (diagnostics) return
      if (current.error?.code === 3) { recover('video.unsupported'); return }
      diagnostics = new AbortController()
      diagnosticTimer = setTimeout(() => diagnostics?.abort(), 10_000)
      // Chromium 对过期地址也可能报告“不支持的来源”，先区分 HTTP 失败与真正的编码错误。
      void fetch(source.url, { method: 'HEAD', signal: diagnostics.signal, credentials: 'omit', cache: 'no-store' }).then(response => {
        if (disposed) return
        const key = response.status === 404 ? 'video.missing' : response.status === 413 ? 'video.tooLarge'
          : response.status === 401 || response.status === 403 || response.status === 410 ? 'video.unavailable'
          : current.error?.code === 4 ? 'video.unsupported' : 'video.unavailable'
        recover(key)
      }).catch(() => { if (!disposed) recover('video.unavailable') }).finally(() => { clearTimeout(diagnosticTimer); diagnostics = undefined })
    }
    let checkedAt = 0, previousFrames = 0, previousDropped = 0
    let healthySince = 0
    const progress = () => {
      if (current.readyState >= 2 && !current.seeking) snapshot.current.time = current.currentTime
      if (!current.paused && current.readyState >= 3) {
        if (!healthySince) healthySince = performance.now()
        else if (performance.now() - healthySince > 5000) automaticRetries.current = 0
      } else healthySince = 0
      if (current.readyState >= 3 && !current.seeking) clearWaiting()
      if (performance.now() - checkedAt < 5000 || current.paused) return
      checkedAt = performance.now()
      const quality = current.getVideoPlaybackQuality?.()
      if (!quality) return
      const frames = quality.totalVideoFrames - previousFrames, dropped = quality.droppedVideoFrames - previousDropped
      previousFrames = quality.totalVideoFrames; previousDropped = quality.droppedVideoFrames
      if (frames >= 60) setPerformanceWarning(dropped / frames > 0.15)
    }
    const events: [string, EventListener][] = [
      ['loadedmetadata', metadata], ['loadeddata', ready], ['canplay', ready], ['playing', clearWaiting], ['seeked', ready],
      ['waiting', startWaiting], ['stalled', () => { if (!current.paused || current.readyState < 1) startWaiting() }],
      ['seeking', startWaiting], ['play', onPlay], ['pause', onPause], ['ended', onPause], ['error', failed], ['timeupdate', progress],
      ['video-playback-error', () => { clearWaiting(); setError('video.playBlocked') }],
    ]
    events.forEach(([name, handler]) => current.addEventListener(name, handler))
    document.addEventListener('play', otherPlay, true)
    startWaiting()
    if (current.readyState >= 1) metadata()
    return () => {
      disposed = true; clearTimeout(bufferTimer.current); clearTimeout(diagnosticTimer); diagnostics?.abort()
      capture(snapshot.current.resume && !current.ended)
      events.forEach(([name, handler]) => current.removeEventListener(name, handler))
      document.removeEventListener('play', otherPlay, true)
      current.pause(); current.removeAttribute('src'); current.load()
    }
  }, [source, active, released, error])

  useEffect(() => () => { download.current?.abort(); clearTimeout(bufferTimer.current) }, [])
  const save = async () => {
    if (saving) return
    const abort = new AbortController(); download.current = abort
    setSaving(true); setSaveError('')
    try { await downloadWorkspaceVideo(sessionId, path, abort.signal, fileRef) }
    catch (reason) { if (!abort.signal.aborted) { const key = videoErrorKey(reason); setSaveError(key === 'video.unavailable' ? 'video.saveFailed' : key) } }
    finally { if (download.current === abort && !abort.signal.aborted) { download.current = null; setSaving(false) } }
  }
  const showVideo = active && !released && source && !error
  const downloadActions = <>
    <button type="button" className="message-video-download" aria-label={t(saving ? 'video.saving' : 'video.save')} title={t(saving ? 'video.saving' : 'video.save')} aria-busy={saving} disabled={saving} onClick={() => void save()}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M5 16v5h14v-5" /></svg></button>
    {saving && <button type="button" onClick={() => { download.current?.abort(); download.current = null; setSaving(false) }}>{t('video.cancelDownload')}</button>}
  </>
  return <section ref={setElement} className={'message-video' + (generated ? ' is-generated' : ' workspace-video-preview')} style={{ '--message-video-aspect': ratio } as CSSProperties} aria-label={t('video.preview')}>
    <div className="message-video-picture" style={{ aspectRatio: String(ratio) }}>
      {showVideo && <><video key={`${source.url}-${source.revision}`} ref={media} src={source.url} playsInline preload="metadata" aria-label={t('video.preview')} />
        <GeneratedVideoControls video={media} source={`${source.url}-${source.revision}`} durationMs={durationMs} saving={saving} onDownload={() => void save()} /></>}
      {(error || !showVideo || waiting) && <div className={'message-video-status' + (showVideo && !error ? ' is-buffering' : '')} role={error ? 'alert' : 'status'}>
        <span>{t(error || (released || !active ? 'video.pausedOffscreen' : showVideo ? 'video.buffering' : 'video.loading'))}</span>
        {error && <button type="button" onClick={retry}>{t('session.retry')}</button>}
      </div>}
      {generated && <div className="message-video-actions is-floating" aria-busy={saving}>{downloadActions}</div>}
    </div>
    {!generated && <div className="message-video-actions">
      <span>{t('video.preview')}{durationMs ? ` · ${Math.round(durationMs / 100) / 10} s` : ''}</span>
      {downloadActions}
    </div>}
    {saveError && <p className="message-video-error" role="alert">{t(saveError)}</p>}
    {performanceWarning && <p className="message-video-warning" role="status">{t('video.performanceWarning')}</p>}
  </section>
}
