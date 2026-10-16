/**
 * [INPUT]: 依赖 React 钩子、协议片段类型、MediaProjectVisuals 的缩略图与素材地址、media-project-filmstrip 的排帧规则、video-frame-source 的连取多帧。
 * [OUTPUT]: 导出 MediaProjectFilmstrip，把视频片段按每秒一帧铺成时间轴上的胶片条。
 * [POS]: design-canvas 媒体工程时间轴的片段视觉；片段只提出「要几帧、取哪些时间点」，取帧缓存在这里统一调度。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { MediaProjectMediaClip } from '@monkeyai/protocol'
import { MediaProjectThumbnail, useWorkspaceMediaUrl } from './MediaProjectVisuals'
import { mediaProjectFilmstripPlan } from './media-project-filmstrip'
import { captureVideoFrames } from './video-frame-source'

interface Filmstrip {
  frames: Array<string | undefined>
  listeners: Set<() => void>
  /** 取帧开着 30s 兜底定时器，没人再看这条胶片条时要能立刻收工。 */
  controller: AbortController
}

/** 同一素材、同一排帧计划只解码一次：同源片段共用，缩放来回也复用已取到的帧。 */
const filmstrips = new Map<string, Filmstrip>()
/** 取帧串行：一屏多个片段同时解码会互相抢带宽和硬件解码器，排队逐条来更稳。 */
let queue: Promise<void> = Promise.resolve()

function openFilmstrip(key: string, url: string, timesMs: number[]) {
  const cached = filmstrips.get(key)
  if (cached) return cached
  const filmstrip: Filmstrip = { frames: timesMs.map(() => undefined), listeners: new Set(), controller: new AbortController() }
  filmstrips.set(key, filmstrip)
  const { signal } = filmstrip.controller
  queue = queue.then(async () => {
    if (signal.aborted) return
    try {
      await captureVideoFrames(url, timesMs, {
        signal,
        onFrame: (index, dataUrl) => {
          filmstrip.frames[index] = dataUrl
          for (const listener of [...filmstrip.listeners]) listener()
        },
      })
    } catch (error) {
      // 取不到帧（地址过期、解码失败）不进缓存，下次挂载还能重试；取消是正常收工，不打扰任何人。
      if ((error as Error)?.name !== 'AbortError') filmstrips.delete(key)
    }
  })
  return filmstrip
}

/**
 * 时间轴片段里的胶片条：按片段当前宽度决定铺几格（宽度够就是一秒一帧），
 * 取帧还没回来时退回单张缩略图，因此片段在任何时刻都有画面，不会先空一块。
 */
export function MediaProjectFilmstrip({ sessionId, designPath, clip }: { sessionId: string; designPath: string; clip: MediaProjectMediaClip }) {
  const host = useRef<HTMLSpanElement>(null)
  const [width, setWidth] = useState(0)
  // 时间轴可能很长，离屏片段先不排帧，滚进来再取画面。
  const [visible, setVisible] = useState(typeof IntersectionObserver === 'undefined')
  const [strip, setStrip] = useState<{ key: string; frames: Array<string | undefined> }>({ key: '', frames: [] })
  const path = `${designPath}/${clip.source}`

  useEffect(() => {
    const element = host.current
    if (!element) return
    const measure = () => setWidth(element.getBoundingClientRect().width)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const element = host.current
    if (!element || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return
      setVisible(true)
      observer.disconnect()
    }, { rootMargin: '160px' })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const plan = useMemo(() => mediaProjectFilmstripPlan(clip, width), [clip.durationMs, clip.sourceStartMs, width])
  // 键带上取样点：同一素材上切开的两段时长可能一样，但素材入点不同，画面不能互相套用。
  const key = `${path}\0${plan.timesMs.join(',')}`
  const url = useWorkspaceMediaUrl(sessionId, visible ? path : undefined)

  useEffect(() => {
    if (!url) return
    const opened = openFilmstrip(key, url, plan.timesMs)
    const publish = () => setStrip({ key, frames: [...opened.frames] })
    publish()
    opened.listeners.add(publish)
    return () => {
      opened.listeners.delete(publish)
      // 没人再看这条胶片条就不再往下取帧：片段被删掉或换了排帧计划后，剩下的帧取来也没处用。
      if (!opened.listeners.size) { opened.controller.abort(); filmstrips.delete(key) }
    }
  }, [key, plan.timesMs, url])

  const frames = strip.key === key ? strip.frames : []
  const ready = frames.some(Boolean)
  return <span ref={host} className="media-project-filmstrip" aria-hidden="true" data-frames={plan.count}>
    {ready
      ? plan.timesMs.map((_, index) => <i key={index} style={frames[index] ? { backgroundImage: `url("${frames[index]}")` } : undefined} />)
      : <MediaProjectThumbnail sessionId={sessionId} path={path} kind="video" />}
  </span>
}
