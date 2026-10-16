import { useEffect, useId, useState, type CSSProperties, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'
import type { MediaProjectTransition } from '@monkeyai/protocol'
import { MEDIA_PROJECT_TRANSITIONS, MEDIA_PROJECT_TRANSITION_DEFAULT_MS, MEDIA_PROJECT_TRANSITION_DRAG_TYPE, mediaProjectTransitionDuration, mediaProjectTransitionEnter, mediaProjectTransitionExit, mediaProjectTransitionExitTransform, mediaProjectTransitionFade, type MediaProjectTransitionEntry, type MediaProjectTransitionPreviewPair } from './media-project-transitions'
import { MediaProjectIcon } from './MediaProjectVisuals'
import { useMediaProjectTransitionPreviews } from './use-media-project-transition-previews'

const USAGE_HINT = '拖到片段边缘（或两个片段之间）以应用'

function TransitionCard({ item, preview, durationMs, dragDisabled, onHint, onDragStateChange }: {
  item: MediaProjectTransitionEntry
  preview: ReturnType<typeof useMediaProjectTransitionPreviews>
  durationMs: number
  dragDisabled: boolean
  onHint(): void
  onDragStateChange?(dragging: boolean): void
}) {
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [progress, setProgress] = useState<number>()
  const [tooltip, setTooltip] = useState<{ left: number; top: number }>()
  const tooltipId = useId()
  const active = hovered || focused
  useEffect(() => {
    if (!active || preview.status !== 'ready' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    let frame = 0, startedAt: number | undefined
    const draw = (now: number) => {
      startedAt ??= now
      // 首尾停留便于辨认两侧画面，只有悬浮/聚焦的卡片跑动画。
      setProgress(Math.min(1, Math.max(0, ((now - startedAt) % (durationMs + 800) - 250) / durationMs)))
      frame = requestAnimationFrame(draw)
    }
    frame = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(frame)
  }, [active, durationMs, preview.key, preview.status])
  const positionTip = (element: HTMLButtonElement) => {
    const rect = element.getBoundingClientRect()
    setTooltip({ left: Math.max(8, Math.min(window.innerWidth - 260, rect.left)), top: rect.bottom + 6 > window.innerHeight - 40 ? rect.top - 36 : rect.bottom + 6 })
  }
  const phase = active ? progress ?? 0 : item.kind.startsWith('fade-') ? .18 : 0
  const enter = mediaProjectTransitionEnter(item.kind, phase)
  const fade = mediaProjectTransitionFade(item.kind, phase)
  const incomingStyle: CSSProperties = { opacity: enter.opacity, transform: `translateX(${enter.translateX}%) scale(${enter.scale})`, clipPath: `inset(0 ${100 - enter.wipe}% 0 0)` }
  const exit = mediaProjectTransitionExitTransform(item.kind, phase)
  const outgoingStyle: CSSProperties = { opacity: 1 - mediaProjectTransitionExit(item.kind, phase), ...(exit ? { transform: `translateX(${exit.translateX}%) scale(${exit.scale})` } : {}) }
  const placeholder = preview.status === 'empty' ? '添加相邻片段预览' : preview.status === 'error' ? '预览不可用' : '读取片段画面…'
  const showTip = active && tooltip
  return <>
    <button type="button" className={`media-project-effect-card media-project-transition-card${active ? ' is-previewing' : ''}`} aria-disabled={dragDisabled} aria-describedby={showTip ? tooltipId : undefined} aria-label={`应用转场 ${item.label}`} draggable={!dragDisabled}
      onMouseEnter={(event: MouseEvent<HTMLButtonElement>) => { positionTip(event.currentTarget); setHovered(true) }} onMouseLeave={() => { setHovered(false); setProgress(undefined) }}
      onFocus={event => { positionTip(event.currentTarget); setFocused(true) }} onBlur={() => { setFocused(false); setProgress(undefined) }}
      onClick={onHint}
      onDragStart={event => { if (dragDisabled) { event.preventDefault(); return } event.dataTransfer.setData(MEDIA_PROJECT_TRANSITION_DRAG_TYPE, item.kind); event.dataTransfer.setData('text/plain', `transition:${item.kind}`); event.dataTransfer.effectAllowed = 'copy'; setHovered(false); setFocused(false); onDragStateChange?.(true) }} onDragEnd={() => onDragStateChange?.(false)}>
      <span className="media-project-effect-thumb media-project-transition-thumb" data-transition={item.kind} data-preview-status={preview.status} aria-hidden="true">
        {preview.status === 'ready' ? <>
          <span className="media-project-transition-scene" style={outgoingStyle}><img src={preview.outgoing} alt="" draggable={false} onError={preview.onError} /></span>
          <span className="media-project-transition-scene is-incoming" style={incomingStyle}><img src={preview.incoming} alt="" draggable={false} onError={preview.onError} /></span>
          {fade && <span className="media-project-transition-shade" style={{ background: fade.color, opacity: fade.opacity }} />}
        </> : <span className="media-project-effect-placeholder"><MediaProjectIcon name="image" size={22} /><span>{placeholder}</span></span>}
      </span>
      <strong>{item.label}</strong><small>{item.description}</small>
    </button>
    {showTip && createPortal(<div id={tooltipId} role="tooltip" className="media-project-transition-tooltip" style={tooltip}>{USAGE_HINT}</div>, document.body)}
  </>
}

export function MediaProjectTransitionPanel({ sessionId, designPath, previewPair, transition, dragDisabled = false, onDragStateChange }: {
  sessionId: string
  designPath: string
  previewPair?: MediaProjectTransitionPreviewPair
  transition?: MediaProjectTransition
  dragDisabled?: boolean
  onDragStateChange?(dragging: boolean): void
}) {
  const [query, setQuery] = useState('')
  const [showHint, setShowHint] = useState(false)
  const preview = useMediaProjectTransitionPreviews({ sessionId, designPath, pair: previewPair })
  const configuredDuration = transition?.durationMs ?? MEDIA_PROJECT_TRANSITION_DEFAULT_MS
  const durationMs = Math.max(1, previewPair ? mediaProjectTransitionDuration(configuredDuration, previewPair.outgoing, previewPair.incoming) : configuredDuration)
  const keyword = query.trim().toLowerCase()
  const list = MEDIA_PROJECT_TRANSITIONS.filter(item => !keyword || item.label.toLowerCase().includes(keyword) || item.description.toLowerCase().includes(keyword))
  return <div className="media-project-effect-panel media-project-transition-panel" role="region" aria-label="转场">
    <label className="media-project-source-search"><MediaProjectIcon name="search" size={14} /><input aria-label="搜索转场" placeholder="搜索转场" value={query} onChange={event => setQuery(event.target.value)} /></label>
    <div className="media-project-effect-scroll">
      <p className="media-project-effect-hint" role={showHint ? 'status' : undefined}>{showHint ? `转场需要拖拽应用，${USAGE_HINT}` : USAGE_HINT}</p>
      <section className="media-project-effect-group">
        <div className="media-project-effect-grid">
          {list.map(item => <TransitionCard key={`${preview.key}:${item.kind}`} item={item} preview={preview} durationMs={durationMs} dragDisabled={dragDisabled} onHint={() => setShowHint(true)} onDragStateChange={onDragStateChange} />)}
        </div>
        {list.length === 0 && <p className="media-project-effect-hint">{`没有找到「${query.trim()}」相关的转场`}</p>}
      </section>
    </div>
  </div>
}
