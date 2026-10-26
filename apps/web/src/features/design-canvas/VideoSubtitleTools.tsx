import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import type { VideoCanvasNode, VideoSubtitle } from '@monkeyai/protocol'
import { drawVideoSubtitle, fitSubtitleFrame, SUBTITLE_FONTS, subtitleVisible } from './video-subtitles'
import { ColorField } from '@/shared/ui/ColorField'
import './video-subtitles.css'

type SubtitleBox = ReturnType<typeof drawVideoSubtitle> & { id: string }
export interface VideoSubtitleEditor {
  subtitles: VideoSubtitle[]
  selectedId?: string
  disabled?: boolean
  previewTiming?: boolean
  onPreview?(previewTiming: boolean): void
  onSelect(id?: string): void
  onChange(subtitles: VideoSubtitle[]): void
}

export function VideoSubtitleOverlay({ subtitles, editor, viewScale = 1 }: { subtitles: VideoSubtitle[]; editor?: VideoSubtitleEditor; viewScale?: number }) {
  const root = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null)
  const [frame, setFrame] = useState({ left: 0, top: 0, width: 0, height: 0 })
  const [boxes, setBoxes] = useState<SubtitleBox[]>([])
  const [editingId, setEditingId] = useState<string>()
  const inlineInput = useRef<HTMLTextAreaElement>(null)
  useEffect(() => { inlineInput.current?.focus({ preventScroll: true }) }, [editingId])
  const drag = useRef<{ pointerId: number; id: string; clientX: number; clientY: number; x: number; y: number; width: number; height: number } | null>(null)
  const latest = useRef({ subtitles, editor, editingId })
  latest.current = { subtitles, editor, editingId }
  const redraw = useRef(() => {})
  useEffect(() => { setEditingId(undefined) }, [editor?.selectedId])
  useLayoutEffect(() => {
    const container = root.current?.parentElement, target = canvas.current
    const video = container?.querySelector('video')
    if (!container || !target || !video) return
    let animation = 0, videoFrame = 0, stopped = false
    const render = () => {
      if (stopped) return
      const fitted = fitSubtitleFrame(container.clientWidth, container.clientHeight, video.videoWidth || 16, video.videoHeight || 9)
      setFrame(current => Object.keys(fitted).every(key => current[key as keyof typeof current] === fitted[key as keyof typeof fitted]) ? current : fitted)
      if (fitted.width <= 0 || fitted.height <= 0) return
      const rect = container.getBoundingClientRect()
      const screenScale = rect.width > 0 ? rect.width / container.clientWidth : 1
      // 布局/命中框仍用节点坐标；位图只按屏幕显示尺寸采样，并限制高 DPI 的分配预算。
      const ratio = Math.min(screenScale * (window.devicePixelRatio || 1), 4096 / Math.max(fitted.width, fitted.height), Math.sqrt(4_000_000 / (fitted.width * fitted.height)))
      const width = Math.max(1, Math.floor(fitted.width * ratio)), height = Math.max(1, Math.floor(fitted.height * ratio))
      if (target.width !== width || target.height !== height) { target.width = width; target.height = height }
      const ctx = target.getContext('2d')
      if (!ctx) return
      ctx.setTransform(width / fitted.width, 0, 0, height / fitted.height, 0, 0); ctx.clearRect(0, 0, fitted.width, fitted.height)
      const state = latest.current, list: SubtitleBox[] = []
      for (const subtitle of state.subtitles) {
        if (!subtitleVisible(subtitle, video.currentTime * 1000) && (state.editor?.selectedId !== subtitle.id || state.editor.previewTiming || !video.paused)) continue
        const box = drawVideoSubtitle(ctx, subtitle, fitted.width, fitted.height)
        list.push({ ...box, id: subtitle.id })
      }
      setBoxes(current => JSON.stringify(current) === JSON.stringify(list) ? current : list)
    }
    const stop = () => { cancelAnimationFrame(animation); if (videoFrame) video.cancelVideoFrameCallback(videoFrame); animation = videoFrame = 0 }
    const loop = () => {
      render()
      if (stopped || video.paused) return
      if (video.requestVideoFrameCallback) videoFrame = video.requestVideoFrameCallback(loop)
      else animation = requestAnimationFrame(loop)
    }
    const play = () => { stop(); loop() }
    const pause = () => { stop(); render() }
    const events = ['loadedmetadata', 'loadeddata', 'seeked', 'timeupdate']
    events.forEach(event => video.addEventListener(event, render))
    video.addEventListener('play', play); video.addEventListener('pause', pause)
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(render)
    observer?.observe(container)
    window.addEventListener('resize', render)
    redraw.current = render
    render()
    if (!video.paused) play()
    void document.fonts?.ready.then(() => { if (!stopped) render() })
    return () => {
      stopped = true; stop(); observer?.disconnect(); window.removeEventListener('resize', render)
      events.forEach(event => video.removeEventListener(event, render))
      video.removeEventListener('play', play); video.removeEventListener('pause', pause)
      redraw.current = () => {}
    }
  }, [])
  useLayoutEffect(() => { redraw.current() }, [subtitles, editor?.selectedId, editor?.previewTiming, editingId, viewScale])
  useEffect(() => { if (editor) root.current?.parentElement?.querySelector('video')?.pause() }, [Boolean(editor)])
  const change = (id: string, patch: Partial<VideoSubtitle>) => {
    const state = latest.current
    if (!state.editor || state.editor.disabled) return
    state.editor.onPreview?.(false)
    state.editor.onChange(state.subtitles.map(item => item.id === id ? { ...item, ...patch } : item))
  }
  return <div ref={root} className="video-subtitle-overlay" aria-label="视频字幕">
    <div className="video-subtitle-frame" style={frame}>
      <canvas ref={canvas} aria-hidden="true" />
      {editor && boxes.map(box => {
        const subtitle = subtitles.find(item => item.id === box.id)
        if (!subtitle) return null
        const style: CSSProperties = { left: box.x, top: box.y, width: box.width, height: box.height }
        return editingId === box.id ? <textarea key={box.id} ref={inlineInput} className="video-subtitle-inline" aria-label="画面字幕内容" maxLength={500} value={subtitle.text}
          style={{ ...style, fontFamily: subtitle.fontFamily, fontWeight: subtitle.fontWeight, fontSize: box.fontSize, lineHeight: `${box.lineHeight}px`, padding: box.padding, color: subtitle.color, background: subtitle.backgroundColor || '#18181b' }}
          disabled={editor.disabled} onChange={event => change(box.id, { text: event.target.value })} onBlur={() => setEditingId(undefined)}
          onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onKeyDown={event => { event.stopPropagation(); if (event.key === 'Escape') setEditingId(undefined) }} />
          : <button key={box.id} type="button" className={'video-subtitle-hit' + (editor.selectedId === box.id ? ' is-selected' : '')} style={style}
            aria-label={`编辑字幕：${subtitle.text}`} disabled={editor.disabled} title="拖动调整位置，双击编辑文字"
            onClick={() => editor.onSelect(box.id)} onDoubleClick={event => { event.stopPropagation(); editor.onSelect(box.id); setEditingId(box.id) }}
            onKeyDown={event => {
              event.stopPropagation()
              if (event.key === 'Enter') { event.preventDefault(); setEditingId(box.id) }
              const step = event.shiftKey ? .05 : .01
              if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
                event.preventDefault()
                change(box.id, { x: Math.max(0, Math.min(1, subtitle.x + (event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0))), y: Math.max(0, Math.min(1, subtitle.y + (event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0))) })
              }
            }}
            onPointerDown={event => {
              event.stopPropagation()
              if (event.button !== 0) return
              event.preventDefault(); editor.onSelect(box.id)
              const rect = event.currentTarget.parentElement!.getBoundingClientRect()
              if (!rect.width || !rect.height) return
              drag.current = { pointerId: event.pointerId, id: box.id, clientX: event.clientX, clientY: event.clientY, x: (box.x + box.width / 2) / frame.width, y: (box.y + box.height / 2) / frame.height, width: rect.width, height: rect.height }
              event.currentTarget.setPointerCapture(event.pointerId)
            }} onPointerMove={event => {
              const origin = drag.current
              if (!origin || origin.pointerId !== event.pointerId) return
              event.stopPropagation()
              change(origin.id, { x: Math.max(0, Math.min(1, origin.x + (event.clientX - origin.clientX) / origin.width)), y: Math.max(0, Math.min(1, origin.y + (event.clientY - origin.clientY) / origin.height)) })
            }} onPointerUp={event => { event.stopPropagation(); drag.current = null }} onPointerCancel={() => { drag.current = null }} onLostPointerCapture={() => { drag.current = null }} />
      })}
    </div>
  </div>
}

function SubtitleNumberInput({ label, value, min, max, step, placeholder, onValueChange, onClear }: {
  label: string; value: number | undefined; min: number; max?: number; step?: number; placeholder?: string
  onValueChange(value: number): void; onClear?(): void
}) {
  // 保留清空、逐位输入等中间状态，不用数值模型反复覆盖正在编辑的文本。
  const [draft, setDraft] = useState<string>()
  return <input aria-label={label} type="number" min={min} max={max} step={step} placeholder={placeholder} value={draft ?? value ?? ''}
    onChange={event => {
      setDraft(event.target.value)
      const next = event.target.valueAsNumber
      if (Number.isFinite(next) && next >= min && (max === undefined || next <= max)) onValueChange(next)
    }}
    onBlur={() => { if (draft === '') onClear?.(); setDraft(undefined) }}
    onKeyDown={event => { if (event.key !== 'Escape') event.stopPropagation(); if (event.key === 'Enter') event.currentTarget.blur() }} />
}

function SubtitleSelect({ label, value, options, disabled, onChange }: {
  label: string; value: string; options: Array<{ value: string; label: string }>; disabled?: boolean; onChange(value: string): void
}) {
  return <Select value={value} items={options} disabled={disabled} onValueChange={next => { if (next !== null) onChange(next) }}>
    <SelectTrigger className="video-watermark-select-trigger video-subtitle-select-trigger" size="sm" aria-label={label}><SelectValue /></SelectTrigger>
    <SelectContent className="video-watermark-select-menu" align="start" alignItemWithTrigger={false} sideOffset={5} onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
      {options.map(option => <SelectItem className="video-watermark-select-item" key={option.value} value={option.value}>{option.label}</SelectItem>)}
    </SelectContent>
  </Select>
}

export function VideoSubtitlePanel({ node, editor, style, onClose }: {
  node: VideoCanvasNode; editor: VideoSubtitleEditor; style?: CSSProperties; onClose(): void
}) {
  const selected = editor.subtitles.find(item => item.id === editor.selectedId)
  const start = node.trimStartMs ?? 0, end = node.trimEndMs ?? node.durationMs
  const update = (patch: Partial<VideoSubtitle>) => editor.onChange(editor.subtitles.map(item => item.id === selected?.id ? { ...item, ...patch } : item))
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented && !editor.disabled) onClose() }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [onClose, editor.disabled])
  return <section className="video-subtitle-panel" style={style} role="dialog" aria-modal="false" aria-label="字幕设置" onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
    <header><div><h2>字幕参数</h2><p>{selected ? `第 ${editor.subtitles.indexOf(selected) + 1} 段字幕 · 编辑内容与样式` : '请在下方时间轴选择字幕'}</p></div><button type="button" aria-label="关闭字幕设置" disabled={editor.disabled} onClick={onClose}>×</button></header>
    <div className="video-subtitle-panel-body"><fieldset disabled={editor.disabled}>
      {selected && <>
        <label className="is-wide">字幕内容<textarea aria-label="字幕内容" maxLength={500} rows={3} value={selected.text} onChange={event => update({ text: event.target.value })} /></label>
        <label>字体<SubtitleSelect label="字幕字体" value={selected.fontFamily} disabled={editor.disabled} options={[...new Set([...SUBTITLE_FONTS, selected.fontFamily])].map(font => ({ value: font, label: font }))} onChange={fontFamily => update({ fontFamily })} /></label>
        <label>字号<SubtitleNumberInput key={selected.id} label="字幕字号" min={12} max={160} value={selected.fontSize} onValueChange={fontSize => update({ fontSize })} /></label>
        <div className="video-subtitle-color"><span>文字颜色</span><ColorField label="字幕颜色" value={selected.color} disabled={editor.disabled} onChange={color => update({ color })} /></div>
        <label>字重<SubtitleSelect label="字幕字重" value={String(selected.fontWeight)} disabled={editor.disabled} options={[...new Set([400, 600, 700, selected.fontWeight])].map(weight => ({ value: String(weight), label: weight === 400 ? '常规' : weight === 600 ? '半粗' : weight === 700 ? '加粗' : String(weight) }))} onChange={value => update({ fontWeight: Number(value) })} /></label>
        <label className="video-subtitle-check is-wide"><input aria-label="字幕底色" type="checkbox" checked={Boolean(selected.backgroundColor)} onChange={event => update({ backgroundColor: event.target.checked ? '#000000' : undefined })} />黑色底色</label>
        <label className="video-subtitle-check is-wide"><input aria-label="全片显示字幕" type="checkbox" checked={selected.startMs === 0 && selected.endMs === undefined} disabled={end === undefined} onChange={event => update(event.target.checked ? { startMs: 0, endMs: undefined } : { startMs: start, endMs: end })} />全片显示</label>
        <>
          <label>开始（秒）<SubtitleNumberInput key={selected.id} label="字幕开始时间" min={0} max={end === undefined ? undefined : (end - start) / 1000} step={0.001} value={Math.max(0, selected.startMs - start) / 1000} onValueChange={seconds => update({ startMs: start + Math.round(seconds * 1000) })} /></label>
          <label>结束（秒）<SubtitleNumberInput key={selected.id} label="字幕结束时间" min={0} max={end === undefined ? undefined : (end - start) / 1000} step={0.001} placeholder="视频结尾" value={selected.endMs === undefined ? (end === undefined ? undefined : (end - start) / 1000) : Math.max(0, selected.endMs - start) / 1000} onValueChange={seconds => update({ endMs: start + Math.round(seconds * 1000) })} onClear={() => update({ endMs: undefined })} /></label>
        </>
      </>}
      {selected ? <p className="is-wide video-subtitle-hint">拖动画面文字定位，双击可直接编辑。</p> : <p className="is-wide video-subtitle-empty">{editor.subtitles.length ? '在下方时间轴选中一段字幕，即可调整参数。' : '点击下方时间轴「＋ 字幕」开始添加。'}</p>}
    </fieldset></div>
    <div className="video-subtitle-clear">
      <button type="button" disabled={editor.disabled || !editor.subtitles.length} onClick={() => {
        if (editor.disabled || !editor.subtitles.length) return
        editor.onChange([]); editor.onSelect(undefined)
      }}>一键去除字幕</button>
      <p className="video-subtitle-hint">仅移除添加的字幕，不处理原视频自带字幕。点击「应用」后保存。</p>
    </div>
  </section>
}
