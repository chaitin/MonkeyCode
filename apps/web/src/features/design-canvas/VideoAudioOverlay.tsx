/**
 * [INPUT]: 依赖文件协调器、窗口词表、视频播放状态和 Web Audio 音量控制。
 * [OUTPUT]: 提供同步音轨播放与时间、音量校正及随语言更新的错误提示。
 * [POS]: 视频容器的附加音轨层；每层拥有并释放自己的远程素材代理。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { VideoAudioTrack } from '@monkeyai/protocol'
import { connect } from '@/services/acp'
import { clientFiles } from '@/services/acp/files'
import './video-audio.css'

export function syncVideoAudio(video: HTMLVideoElement, audio: HTMLAudioElement, track: VideoAudioTrack, gain: GainNode) {
  const elapsed = video.currentTime * 1000 - track.startMs
  const active = elapsed >= 0 && elapsed < track.sourceEndMs - track.sourceStartMs
  const audible = active && !track.muted && !video.muted && video.volume > 0 && track.volume > 0
  gain.gain.value = audible ? track.volume * video.volume : 0
  if (audio.playbackRate !== video.playbackRate) audio.playbackRate = video.playbackRate
  const target = Math.max(track.sourceStartMs, Math.min(track.sourceEndMs, track.sourceStartMs + elapsed)) / 1000
  if (audio.readyState >= 1 && Math.abs(audio.currentTime - target) > (video.paused || video.seeking ? .02 : .15)) audio.currentTime = target
  const playing = audible && !video.paused && !video.ended && !video.seeking && video.readyState >= 2
  if (!playing && !audio.paused) audio.pause()
  return playing
}

function AudioLayer({ sessionId, designPath, track, video, context }: { sessionId: string; designPath: string; track: VideoAudioTrack; video: HTMLVideoElement; context(): AudioContext }) {
  const { t } = useTranslation()
  const [url, setUrl] = useState<string>()
  const latest = useRef(track)
  latest.current = track
  const sync = useRef(() => {})
  const [error, setError] = useState<{ key: 'readFailed' | 'engineFailed' | 'playFailed' | 'loadFailed'; detail?: string }>()
  useEffect(() => {
    let active = true, resourceUrl: string | undefined
    setUrl(undefined)
    void connect().then(agent => clientFiles.resourceUrl(agent, { sessionId, path: `${designPath}/${track.source}` }))
      .then(value => {
        if (!active) { clientFiles.releaseResource(value); return }
        if (!value) { setError({ key: 'readFailed' }); video.pause(); return }
        resourceUrl = value
        setUrl(value)
        setError(undefined)
      })
      .catch(reason => { if (active) { setError({ key: 'readFailed', detail: reason instanceof Error ? reason.message : undefined }); video.pause() } })
    return () => { active = false; if (resourceUrl) clientFiles.releaseResource(resourceUrl) }
  }, [sessionId, designPath, track.source, video])
  useEffect(() => {
    if (!url) return
    // 每次 effect 创建新元素，避免 StrictMode 重挂载时重复绑定 Web Audio source。
    const element = document.createElement('audio')
    element.crossOrigin = 'anonymous'; element.preload = 'auto'
    let frame = 0, disposed = false, pending = false, waiting = false
    let source: MediaElementAudioSourceNode, gain: GainNode, engine: AudioContext
    try {
      engine = context(); source = engine.createMediaElementSource(element); gain = engine.createGain()
      source.connect(gain); gain.connect(engine.destination)
    } catch (error) { setError({ key: 'engineFailed', detail: error instanceof Error ? error.message : undefined }); video.pause(); return }
    const failed = (error: unknown) => { if (!disposed && !(error instanceof Error && error.name === 'AbortError' && (video.paused || video.seeking))) { setError({ key: 'playFailed', detail: error instanceof Error ? error.message : undefined }); video.pause() } }
    const update = () => {
      if (disposed) return
      const playing = syncVideoAudio(video, element, latest.current, gain)
      if (waiting) { element.pause(); return }
      if (playing && element.readyState >= 2 && element.paused && !pending) {
        pending = true
        void engine.resume().then(() => { if (!disposed && !waiting && syncVideoAudio(video, element, latest.current, gain)) return element.play() }).catch(failed).finally(() => { pending = false })
      }
    }
    const loop = () => { update(); if (!disposed && !video.paused) frame = requestAnimationFrame(loop) }
    const refresh = () => { cancelAnimationFrame(frame); update(); if (!video.paused) frame = requestAnimationFrame(loop) }
    const play = () => { setError(undefined); waiting = false; refresh() }
    const stall = () => { waiting = true; element.pause() }
    const events = ['pause', 'ended', 'seeking', 'seeked', 'timeupdate', 'volumechange', 'ratechange', 'loadedmetadata']
    events.forEach(event => video.addEventListener(event, refresh)); video.addEventListener('play', play); video.addEventListener('playing', play); video.addEventListener('waiting', stall)
    element.addEventListener('loadeddata', refresh)
    element.onerror = () => { if (!disposed) { setError({ key: 'loadFailed' }); video.pause() } }
    element.src = url
    sync.current = refresh; refresh()
    return () => { disposed = true; sync.current = () => {}; cancelAnimationFrame(frame); events.forEach(event => video.removeEventListener(event, refresh)); video.removeEventListener('play', play); video.removeEventListener('playing', play); video.removeEventListener('waiting', stall); element.removeEventListener('loadeddata', refresh); element.onerror = null; element.pause(); element.removeAttribute('src'); element.load(); source.disconnect(); gain.disconnect() }
  }, [url, video, context])
  useEffect(() => { sync.current() }, [track])
  return error ? <span role="alert" className="video-audio-error">{t('videoEdit.audioTracks.' + error.key, { name: track.title || t('canvasItem.audio') })}{error.detail && <> <bdi>{error.detail}</bdi></>}</span> : null
}

export function VideoAudioOverlay({ sessionId, designPath, tracks }: { sessionId: string; designPath: string; tracks: VideoAudioTrack[] }) {
  const root = useRef<HTMLSpanElement>(null)
  const [video, setVideo] = useState<HTMLVideoElement>()
  const audioContext = useRef<AudioContext | undefined>(undefined)
  const context = useCallback(() => audioContext.current ??= new AudioContext(), [])
  useLayoutEffect(() => { setVideo(root.current?.parentElement?.querySelector('video') ?? undefined) }, [])
  useEffect(() => () => { const engine = audioContext.current; audioContext.current = undefined; void engine?.close().catch(() => {}) }, [])
  return <span ref={root} className="video-audio-overlay">{video && tracks.map(track => <AudioLayer key={`${track.id}:${track.source}`} sessionId={sessionId} designPath={designPath} track={track} video={video} context={context} />)}</span>
}
