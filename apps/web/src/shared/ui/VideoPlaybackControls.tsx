/**
 * [INPUT]: 依赖界面语言、video 元素、裁剪边界、播放状态与 video-playback.css。
 * [OUTPUT]: 提供 VideoPlaybackControls、播放边界、预览自动播放及控件闲置 hook。
 * [POS]: 画布与文件共用播放控制；来源读取由调用方负责。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import './video-playback.css'

export function videoPlaybackBounds(video: { duration: number }, trimStartMs = 0, trimEndMs?: number, durationMs?: number) {
  const start = trimStartMs / 1000
  const storedEnd = (trimEndMs ?? durationMs ?? 0) / 1000
  const explicitTrim = trimEndMs !== undefined && durationMs !== undefined && durationMs > trimEndMs + 20
  return { start, end: explicitTrim ? storedEnd : Math.max(storedEnd, Number.isFinite(video.duration) ? video.duration : 0) }
}

/** 预览弹窗里画面就绪即播一次；换源后能再次自动播放，浏览器拒绝时静默停在首帧，不弹错误。 */
export function autoplayPreviewMedia(media: HTMLVideoElement) {
  const source = media.getAttribute('src')
  if (!source || !media.paused || media.dataset.previewAutoplaySource === source) return
  media.dataset.previewAutoplaySource = source
  void media.play().catch(() => {})
}


/** 普通视频与工程合成预览共用悬浮播放条的自动隐藏约定。 */
export function useVideoControlsIdle(controls: RefObject<HTMLDivElement | null>, playing: boolean, visible: boolean, fullscreen: boolean, inline = false, source = '') {
  const [idle, setIdle] = useState(false)
  useEffect(() => {
    const player = controls.current?.parentElement
    if (!player || inline) return
    let timer: number | undefined
    const reveal = () => {
      setIdle(false)
      window.clearTimeout(timer)
      if (!playing || !visible && !fullscreen) return
      timer = window.setTimeout(() => {
        const focused = document.activeElement
        if (controls.current?.matches(':hover') || controls.current?.contains(focused) && focused?.matches(':focus-visible')) return
        setIdle(true)
      }, 1500)
    }
    const events = ['pointermove', 'pointerdown', 'focusin', 'focusout', 'keydown']
    reveal()
    events.forEach(event => player.addEventListener(event, reveal))
    return () => {
      window.clearTimeout(timer)
      events.forEach(event => player.removeEventListener(event, reveal))
    }
  }, [controls, visible, fullscreen, playing, inline, source])
  return idle
}

export function VideoPlaybackControls({ video, source, visible = true, disabled = false, layout = 'overlay', startMs, endMs, durationMs, onBeforePlay, actions, keepVisible = false }: {
  video: RefObject<HTMLVideoElement | null>; source: string; visible?: boolean; disabled?: boolean; layout?: 'overlay' | 'inline'
  startMs?: number; endMs?: number; durationMs?: number; onBeforePlay?(media: HTMLVideoElement): void
  actions?: ReactNode; keepVisible?: boolean
}) {
  const { t, i18n } = useTranslation()
  const clockDigits = useMemo(() => new Intl.NumberFormat(i18n.language, { minimumIntegerDigits: 2, useGrouping: false }), [i18n.language])
  const formatTime = (seconds: number) => clockDigits.format(Math.floor(seconds / 60)) + ':' + clockDigits.format(Math.floor(seconds % 60))
  const controls = useRef<HTMLDivElement>(null)
  const [state, setState] = useState({ playing: false, muted: false, current: 0, duration: 0 })
  const [fullscreen, setFullscreen] = useState(false)
  const [fullscreenError, setFullscreenError] = useState(false)
  const pendingSeek = useRef<number | undefined>(undefined)
  const seekTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const commitSeek = () => {
    clearTimeout(seekTimer.current); seekTimer.current = undefined
    if (video.current && pendingSeek.current !== undefined) video.current.currentTime = pendingSeek.current
    pendingSeek.current = undefined
  }
  useEffect(() => () => { clearTimeout(seekTimer.current); pendingSeek.current = undefined }, [source])
  const idle = useVideoControlsIdle(controls, state.playing, visible, fullscreen, layout === 'inline', source)
  useEffect(() => {
    const media = video.current
    if (!media) return
    const sync = () => setState({ playing: !media.paused && !media.ended, muted: media.muted || media.volume === 0, current: pendingSeek.current ?? media.currentTime, duration: media.duration })
    const events = ['loadedmetadata', 'durationchange', 'timeupdate', 'seeked', 'play', 'pause', 'ended', 'volumechange']
    sync()
    events.forEach(event => media.addEventListener(event, sync))
    return () => events.forEach(event => media.removeEventListener(event, sync))
  }, [video, source])
  useEffect(() => {
    const sync = () => setFullscreen(Boolean(document.fullscreenElement?.contains(controls.current)))
    document.addEventListener('fullscreenchange', sync)
    return () => document.removeEventListener('fullscreenchange', sync)
  }, [])
  const { start, end } = videoPlaybackBounds({ duration: state.duration }, startMs, endMs, durationMs)
  const current = Math.max(start, Math.min(end, state.current))
  const progress = end > start ? (current - start) / (end - start) * 100 : 0
  const togglePlayback = () => {
    const media = video.current
    if (!media) return
    const shouldPlay = media.paused
    onBeforePlay?.(media)
    delete media.dataset.hoverHandoff
    media.dataset.userPlayback = shouldPlay ? 'true' : 'false'
    if (shouldPlay) delete media.dataset.hoverPreviewSuppressed
    else media.dataset.hoverPreviewSuppressed = 'true'
    if (shouldPlay) {
      if (media.currentTime < start || media.currentTime >= end) media.currentTime = start
      void media.play().catch(() => { delete media.dataset.userPlayback; media.dispatchEvent(new media.ownerDocument.defaultView!.Event('video-playback-error')) })
    } else media.pause()
  }
  const seekBar = <input className="video-playback-progress" type="range" dir="ltr" aria-label={t('video.controls.position')} aria-valuetext={formatTime(Math.max(0, current - start))} min={start} max={Math.max(start, end)} step="0.01" value={current} disabled={disabled || end <= start}
    style={{ '--video-progress': `${progress}%` } as CSSProperties} onChange={event => {
      pendingSeek.current = Number(event.target.value)
      if (seekTimer.current === undefined) seekTimer.current = setTimeout(commitSeek, 100)
      setState(state => ({ ...state, current: Number(event.target.value) }))
    }} onPointerUp={commitSeek} onKeyUp={commitSeek} onBlur={commitSeek} />
  return <div ref={controls} className={`video-playback-controls${layout === 'inline' ? ' is-inline' : ''}`} hidden={!keepVisible && (layout !== 'inline' && idle || !visible && !fullscreen)} role="group" aria-label={t('video.controls.group')}
    onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()} onKeyUp={event => event.stopPropagation()}>
    <div className="video-playback-row" dir={layout === 'inline' ? 'ltr' : undefined}>
      <button type="button" aria-label={t(state.playing ? 'video.controls.pause' : 'video.controls.play')} disabled={disabled} onClick={togglePlayback}>
        <svg viewBox="0 0 24 24" aria-hidden="true">{state.playing ? <path className="video-playback-solid" d="M6 4h4v16H6zM14 4h4v16h-4z" /> : <path className="video-playback-solid" d="m7 3 14 9-14 9Z" />}</svg>
      </button>
      <span dir="ltr" className="video-playback-time">{formatTime(Math.max(0, current - start))}{layout === 'overlay' && ` / ${formatTime(Math.max(0, end - start))}`}</span>
      {layout === 'inline' ? <>{seekBar}<span dir="ltr" className="video-playback-time video-playback-duration">{formatTime(Math.max(0, end - start))}</span></> : <span className="video-playback-spacer" />}
      <button type="button" aria-label={t(state.muted ? 'video.controls.unmute' : 'video.controls.mute')} aria-pressed={state.muted} disabled={disabled} onClick={() => {
        const media = video.current
        if (!media) return
        const muted = !state.muted
        if (media.dataset.hoverPreviewActive === 'true') { onBeforePlay?.(media); delete media.dataset.hoverHandoff; void media.play().catch(() => { delete media.dataset.userPlayback }) }
        media.muted = muted
        if (!muted && media.volume === 0) media.volume = 1
      }}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m11 3-6 5H2v8h3l6 5Z" />{state.muted ? <path d="m16 8 6 8m0-8-6 8" /> : <path d="M15 7a7 7 0 0 1 0 10m4-13a11 11 0 0 1 0 16" />}</svg></button>
      <button type="button" aria-label={t(fullscreen ? 'video.controls.exitFullscreen' : 'video.controls.fullscreen')} onClick={async () => {
        const target = controls.current?.closest<HTMLElement>('.design-video-picture, .video-color-player, .message-video-picture')
        setFullscreenError(false)
        try { if (fullscreen) await document.exitFullscreen(); else await target?.requestFullscreen() }
        catch { setFullscreenError(true) }
      }}><svg viewBox="0 0 24 24" aria-hidden="true">{fullscreen ? <path d="M9 2v7H2m13-7v7h7M2 15h7v7m6 0v-7h7" /> : <path d="M8 2H2v6m14-6h6v6M2 16v6h6m14-6v6h-6" />}</svg></button>
      {actions}
    </div>
    {layout === 'overlay' && seekBar}
    {fullscreenError && <span className="video-playback-error" role="alert">{t('video.controls.fullscreenFailed')}</span>}
  </div>
}
