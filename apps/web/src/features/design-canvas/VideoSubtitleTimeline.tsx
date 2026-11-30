/**
 * [INPUT]: 读取视频播放器、字幕草稿、界面语言与列表排序交互。
 * [OUTPUT]: 提供字幕时间轴、片段排序、时间范围编辑与应用入口。
 * [POS]: 时间轴按物理时间递增，字幕正文与编辑状态由调用方保存。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { useMemo, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type DragEvent, type RefObject } from 'react'
import type { VideoCanvasNode, VideoSubtitle } from '@monkeyai/protocol'
import type { VideoSubtitleEditor } from './VideoSubtitleTools'
import { useListReorder } from '@/shared/ui/useListReorder'
import { ListDropIndicator } from '@/shared/ui/ListDropIndicator'
import { createVideoSubtitle, SubtitleSaveError } from './video-subtitles'
import './video-subtitles.css'

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

export function VideoSubtitleTimeline({ node, editor, videoRoot, style, onClose, onConfirm }: {
  node: VideoCanvasNode; editor: VideoSubtitleEditor; videoRoot: RefObject<HTMLDivElement | null>; style?: CSSProperties
  onClose(): void; onConfirm(): Promise<void>
}) {
  const { t, i18n } = useTranslation()
  const formatter = useMemo(() => new Intl.NumberFormat(i18n.language, { style: 'unit', unit: 'second', unitDisplay: 'narrow', minimumFractionDigits: 1, maximumFractionDigits: 1 }), [i18n.language])
  const seconds = (value: number) => formatter.format(value / 1000)
  const [failure, setError] = useState<Error | null>(null)
  const error = failure instanceof SubtitleSaveError ? t('subtitleEditor.' + failure.reason) : failure?.message || (failure ? t('subtitleEditor.saveFailed') : '')
  const video = useRef<HTMLVideoElement | null>(null)
  const tracks = useRef<HTMLDivElement>(null)
  const [scrollbarGutter, setScrollbarGutter] = useState(0)
  useLayoutEffect(() => {
    const container = tracks.current
    const selected = container && Array.from(container.children).find((item): item is HTMLElement => item instanceof HTMLElement && item.dataset.subtitleId === editor.selectedId)
    if (!container || !selected || !container.clientHeight) return
    const top = selected.offsetTop, bottom = top + selected.offsetHeight
    if (bottom > container.scrollTop + container.clientHeight) container.scrollTop = bottom - container.clientHeight
    else if (top < container.scrollTop) container.scrollTop = top
  }, [editor.selectedId, editor.subtitles.length, style?.height])
  const [duration, setDuration] = useState(node.durationMs ?? 0)
  const [currentMs, setCurrentMs] = useState(node.trimStartMs ?? 0)
  const [playing, setPlaying] = useState(false)
  const drag = useRef<{ pointerId: number; mode: 'move' | 'start' | 'end'; subtitle: VideoSubtitle; x: number; width: number } | null>(null)
  const start = node.trimStartMs ?? 0, end = node.trimEndMs ?? node.durationMs ?? duration
  const length = Math.max(0, end - start)
  useLayoutEffect(() => {
    const scroller = tracks.current
    if (!scroller) return
    const sync = () => setScrollbarGutter(Math.max(0, scroller.offsetWidth - scroller.clientWidth))
    sync()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(sync)
    observer.observe(scroller)
    return () => observer.disconnect()
  }, [length, editor.subtitles.length])
  const latest = useRef({ editor, start, end })
  latest.current = { editor, start, end }
  useEffect(() => {
    const container = videoRoot.current
    if (!container) return
    let cleanup = () => {}
    const bind = () => {
      const target = Array.from(container.querySelectorAll<HTMLElement>('[data-canvas-node]')).find(item => item.dataset.canvasNode === node.id)?.querySelector('video') ?? null
      if (target === video.current) return
      cleanup(); video.current = target
      if (!target) return
      const sync = () => {
        if (Number.isFinite(target.duration)) setDuration(Math.round(target.duration * 1000))
        setCurrentMs(target.currentTime * 1000); setPlaying(!target.paused)
      }
      const events = ['loadedmetadata', 'timeupdate', 'seeked', 'play', 'pause']
      events.forEach(event => target.addEventListener(event, sync))
      sync()
      cleanup = () => events.forEach(event => target.removeEventListener(event, sync))
    }
    bind()
    const observer = new MutationObserver(bind)
    observer.observe(container, { childList: true, subtree: true })
    return () => { cleanup(); observer.disconnect(); video.current = null }
  }, [node.id, node.source, videoRoot])
  const seek = (time: number) => {
    const next = clamp(time, start, end)
    setCurrentMs(next)
    editor.onPreview?.(true)
    if (video.current) { video.current.pause(); video.current.currentTime = next / 1000 }
  }
  const select = (subtitle: VideoSubtitle) => { editor.onSelect(subtitle.id); seek(clamp(subtitle.startMs, start, Math.max(start, end - 1))) }
  const visibleRange = (subtitle: VideoSubtitle) => ({ startMs: clamp(subtitle.startMs, start, end), endMs: clamp(subtitle.endMs ?? end, start, end) })
  const endDrag = () => { drag.current = null }
  const remove = (id: string) => {
    if (editor.disabled) return
    const index = editor.subtitles.findIndex(item => item.id === id)
    const list = editor.subtitles.filter(item => item.id !== id)
    editor.onChange(list)
    if (editor.selectedId === id) {
      const next = list[index] ?? list[index - 1]
      if (next) select(next)
      else editor.onSelect(undefined)
    }
  }
  const reorder = useListReorder({
    ids: editor.subtitles.map(item => item.id), disabled: editor.disabled,
    onMove: (id, beforeId) => {
      const item = editor.subtitles.find(item => item.id === id)!
      const list = editor.subtitles.filter(item => item.id !== id)
      list.splice(beforeId === null ? list.length : list.findIndex(item => item.id === beforeId), 0, item)
      editor.onChange(list)
    },
  })
  const startReorder = (event: DragEvent<HTMLButtonElement>, id: string) => {
    reorder.handleProps(id).onDragStart(event)
    if (event.defaultPrevented) return
    const row = event.currentTarget.closest<HTMLElement>('[data-reorder-item]')!
    const bounds = row.getBoundingClientRect()
    event.dataTransfer.setDragImage(row, event.clientX - bounds.left, event.clientY - bounds.top)
  }
  const validationEnd = node.trimEndMs ?? node.durationMs
  const valid = editor.subtitles.every(item => item.text.trim() && Number.isFinite(item.startMs) && item.startMs >= 0 && item.startMs < 86_400_000 && (item.endMs === undefined || Number.isFinite(item.endMs) && item.endMs > item.startMs && item.endMs <= 86_400_000) && (item.startMs === 0 && item.endMs === undefined || validationEnd === undefined || item.startMs < validationEnd))
  const notice = error || (!valid ? t('subtitleEditor.invalid') : t('subtitleEditor.orderHint'))
  return <section className="video-subtitle-timeline" style={style} aria-label={t('subtitleEditor.timeline')} onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()} onKeyDown={event => { if (event.key !== 'Escape') event.stopPropagation() }}>
    <header>
      <strong>{t('subtitleEditor.timeline')}</strong>
      <button type="button" aria-label={playing ? t('subtitleEditor.pausePreview') : t('subtitleEditor.playPreview')} disabled={!length} onClick={() => {
        const target = video.current
        if (!target) return
        if (target.paused) {
          editor.onPreview?.(true)
          if (target.currentTime * 1000 < start || target.currentTime * 1000 >= end) target.currentTime = start / 1000
          void target.play().catch(() => {})
        } else target.pause()
      }}>{playing ? t('subtitleEditor.pause') : t('subtitleEditor.play')}</button>
      <span dir="ltr">{seconds(clamp(currentMs - start, 0, length))} / {seconds(length)}</span>
      <button type="button" className="video-subtitle-timeline-add" disabled={editor.disabled || !length || editor.subtitles.length >= 50} onClick={() => {
        const from = clamp(Math.round(currentMs), start, Math.max(start, end - Math.min(2000, length)))
        const item = { ...createVideoSubtitle(t('subtitleEditor.seed')), startMs: from, endMs: Math.min(end, from + 2000) }
        editor.onChange([...editor.subtitles, item]); select(item)
      }}>{t('subtitleEditor.add')}</button>
    </header>
    {length > 0 ? <div className="video-subtitle-stage" dir="ltr" style={{ '--playhead': clamp((currentMs - start) / length, 0, 1), '--subtitle-gutter': `${scrollbarGutter}px` } as CSSProperties}>
      <div className="video-subtitle-time-ruler" aria-hidden="true">{Array.from({ length: 5 }, (_, index) => <span key={index}>{seconds(length * index / 4)}</span>)}</div>
      <input className="video-subtitle-scrubber" aria-label={t('subtitleEditor.scrub')} type="range" min={0} max={length} step={10} value={clamp(currentMs - start, 0, length)} onChange={event => seek(start + Number(event.target.value))} />
      <div className="video-subtitle-playhead" aria-hidden="true" />
      <div ref={tracks} className="video-subtitle-tracks" aria-label={t('subtitleEditor.clips')} {...reorder.listProps}>
        {editor.subtitles.map((subtitle, index) => {
          const range = visibleRange(subtitle)
          return <div className="video-subtitle-track" key={subtitle.id} data-subtitle-id={subtitle.id} data-selected={editor.selectedId === subtitle.id || undefined} {...reorder.itemProps(subtitle.id)}>
            <ListDropIndicator placement={reorder.placement(subtitle.id)} />
            <button type="button" className="video-subtitle-track-order" aria-label={t('subtitleEditor.reorder', { index: index + 1 })} title={t('subtitleEditor.reorderHint')} disabled={editor.disabled} {...reorder.handleProps(subtitle.id)} onDragStart={event => startReorder(event, subtitle.id)} onClick={() => select(subtitle)}>
              <svg width="10" height="14" viewBox="0 0 12 16" fill="currentColor" aria-hidden="true">{[4, 8, 12].map(y => <g key={y}><circle cx="4" cy={y} r="1" /><circle cx="8" cy={y} r="1" /></g>)}</svg>
              <span className="video-subtitle-track-number">{index + 1}</span>
            </button>
            <div className="video-subtitle-track-lane" onPointerDown={event => {
              if (event.button !== 0) return
              const rect = event.currentTarget.getBoundingClientRect()
              if (rect.width) seek(start + clamp((event.clientX - rect.left) / rect.width, 0, 1) * length)
            }}>
              {range.endMs > range.startMs && <div className={'video-subtitle-clip' + (editor.selectedId === subtitle.id ? ' is-selected' : '')}
                style={{ left: `${(range.startMs - start) / length * 100}%`, width: `${(range.endMs - range.startMs) / length * 100}%` }}
                onPointerDown={event => {
                  event.stopPropagation()
                  if (editor.disabled || event.button !== 0) return
                  event.preventDefault(); select(subtitle)
                  const width = event.currentTarget.parentElement!.getBoundingClientRect().width
                  if (!width) return
                  const handle = (event.target as HTMLElement).closest<HTMLElement>('[data-subtitle-edge]')
                  drag.current = { pointerId: event.pointerId, mode: handle?.dataset.subtitleEdge === 'start' ? 'start' : handle ? 'end' : 'move', subtitle: { ...subtitle, ...range }, x: event.clientX, width }
                  event.currentTarget.setPointerCapture(event.pointerId)
                }} onPointerMove={event => {
                  const origin = drag.current, state = latest.current
                  if (!origin || origin.pointerId !== event.pointerId || state.editor.disabled) return
                  const delta = Math.round((event.clientX - origin.x) / origin.width * (state.end - state.start) / 10) * 10
                  const from = origin.subtitle.startMs, to = origin.subtitle.endMs!
                  const minimum = Math.min(100, to - from)
                  const nextStart = origin.mode === 'end' ? from : origin.mode === 'start' ? clamp(from + delta, state.start, to - minimum) : clamp(from + delta, state.start, state.end - (to - from))
                  const nextEnd = origin.mode === 'start' ? to : origin.mode === 'end' ? clamp(to + delta, from + minimum, state.end) : nextStart + to - from
                  state.editor.onChange(state.editor.subtitles.map(item => item.id === subtitle.id ? { ...item, startMs: nextStart, endMs: nextEnd } : item))
                  seek(nextStart)
                }} onPointerUp={endDrag} onPointerCancel={endDrag} onLostPointerCapture={endDrag}>
                <button type="button" className="video-subtitle-edge" data-subtitle-edge="start" aria-label={t('subtitleEditor.startEdge', { index: index + 1 })} disabled={editor.disabled} onKeyDown={event => {
                  if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return
                  event.preventDefault()
                  const next = clamp(range.startMs + (event.key === 'ArrowLeft' ? -100 : 100), start, range.endMs - Math.min(100, range.endMs - range.startMs))
                  editor.onChange(editor.subtitles.map(item => item.id === subtitle.id ? { ...item, startMs: next, endMs: range.endMs } : item)); seek(next)
                }} />
                <button type="button" className="video-subtitle-clip-label" dir="auto" aria-pressed={editor.selectedId === subtitle.id} disabled={editor.disabled} title={`${subtitle.text} · ${seconds(range.startMs - start)} — ${seconds(range.endMs - start)}`} onClick={() => select(subtitle)} onKeyDown={event => {
                  if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return
                  event.preventDefault()
                  const from = clamp(range.startMs + (event.key === 'ArrowLeft' ? -100 : 100), start, end - (range.endMs - range.startMs))
                  editor.onChange(editor.subtitles.map(item => item.id === subtitle.id ? { ...item, startMs: from, endMs: from + range.endMs - range.startMs } : item)); seek(from)
                }}>{subtitle.text || t('subtitleEditor.empty')}</button>
                <button type="button" className="video-subtitle-edge" data-subtitle-edge="end" aria-label={t('subtitleEditor.endEdge', { index: index + 1 })} disabled={editor.disabled} onKeyDown={event => {
                  if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return
                  event.preventDefault()
                  const next = clamp(range.endMs + (event.key === 'ArrowLeft' ? -100 : 100), range.startMs + Math.min(100, range.endMs - range.startMs), end)
                  editor.onChange(editor.subtitles.map(item => item.id === subtitle.id ? { ...item, startMs: range.startMs, endMs: next } : item)); seek(range.startMs)
                }} />
              </div>}
            </div>
            <button type="button" className="video-subtitle-track-delete" aria-label={t('subtitleEditor.remove', { index: index + 1 })} title={t('subtitleEditor.delete')} disabled={editor.disabled} onClick={() => remove(subtitle.id)}>
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2 4h12M6 4V2h4v2M4 4l1 10h6l1-10M7 7v4M9 7v4" /></svg>
            </button>
          </div>
        })}
        {!editor.subtitles.length && <p dir="auto">{t('subtitleEditor.atPlayhead')}</p>}
      </div>
    </div> : <p className="video-subtitle-timeline-hint">{t('subtitleEditor.loading')}</p>}
    <footer>
      <span className="video-subtitle-timeline-notice" role={!valid || error ? 'alert' : undefined} title={!valid || error ? notice : t('subtitleEditor.notice')}>{notice}</span>
      <button type="button" disabled={editor.disabled} onClick={onClose}>{t('common.cancel')}</button>
      <button type="button" className="is-primary" disabled={!valid || editor.disabled} onClick={() => { setError(null); void onConfirm().catch(error => setError(error instanceof Error ? error : new Error())) }}>{editor.disabled ? t('subtitleEditor.saving') : t('subtitleEditor.apply')}</button>
    </footer>
  </section>
}
