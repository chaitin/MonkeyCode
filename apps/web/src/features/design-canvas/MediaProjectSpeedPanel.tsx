import { useEffect, useRef, useState } from 'react'
import type { MediaProjectClip, MediaProjectMediaClip, MediaProjectSpeedKeyframe, MediaProjectSpeedRamp } from '@monkeyai/protocol'
import { CURVE_MAX_SPEED, CURVE_MIN_SPEED, CURVE_SPEED_PRESETS, SPEED_CURVE_PRESETS, SPEED_PRESETS, mediaProjectSpeedData, mediaProjectSpeedEngine, updateMediaProjectSpeed } from './media-project-speed'

export interface MediaProjectSpeedProps {
  clip: MediaProjectMediaClip
  disabled: boolean
  currentMs: number
  getCurrentMs?(): number
  hasLinkedAudio?: boolean
  onChange(update: (clip: MediaProjectClip) => MediaProjectClip): void
  onSpeedChange?(patch: { speed?: number; reversed?: boolean }, applyToAudio: boolean): void
  onBeginChange?(): void
  onEndChange?(): void
}

// MiniMax clip-studio p0：相同的对数纵轴、100 个绘图采样、10px 命中范围与拖动阈值。
function SpeedCurveGraph({ data, speed, disabled, onChange, onBeginChange, onEndChange }: { data: MediaProjectSpeedRamp; speed: number; disabled: boolean; onChange(frames: MediaProjectSpeedKeyframe[]): void; onBeginChange?(): void; onEndChange?(): void }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const gesture = useRef<{ id?: string; downX: number; downY: number; dragged: boolean } | undefined>(undefined)
  const frames = [...data.keyframes].sort((a, b) => a.time - b.time)
  const x = (time: number) => 20 + time / data.originalDuration * 240
  const y = (value: number) => 20 + 80 * (1 - (Math.log(value) - Math.log(.1)) / (Math.log(20) - Math.log(.1)))
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, 280, 120); ctx.fillStyle = '#1a1a1a'; ctx.fillRect(0, 0, 280, 120)
    ctx.strokeStyle = '#333'; ctx.lineWidth = 1
    for (let i = 0; i <= 4; i++) { ctx.beginPath(); ctx.moveTo(20, 20 + 80 * i / 4); ctx.lineTo(260, 20 + 80 * i / 4); ctx.stroke() }
    ctx.setLineDash([5, 5]); ctx.strokeStyle = '#444'; ctx.beginPath(); ctx.moveTo(20, y(1)); ctx.lineTo(260, y(1)); ctx.stroke(); ctx.setLineDash([])
    ctx.strokeStyle = '#22c55e'; ctx.lineWidth = 2; ctx.beginPath()
    for (let i = 0; i <= 100; i++) {
      const time = i / 100 * data.originalDuration
      let value = speed
      if (frames.length) {
        if (time <= frames[0]!.time) value = frames[0]!.speed
        else if (time >= frames[frames.length - 1]!.time) value = frames[frames.length - 1]!.speed
        else { const index = frames.findIndex((a, index) => frames[index + 1] && time >= a.time && time <= frames[index + 1]!.time); const a = frames[index]!, b = frames[index + 1]!; value = a.speed + (b.speed - a.speed) * (time - a.time) / Math.max(.000001, b.time - a.time) }
      }
      if (i === 0) ctx.moveTo(x(time), y(value)); else ctx.lineTo(x(time), y(value))
    }
    ctx.stroke()
    for (const frame of frames) { ctx.beginPath(); ctx.arc(x(frame.time), y(frame.speed), 6, 0, Math.PI * 2); ctx.fillStyle = '#22c55e'; ctx.fill(); ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke() }
    ctx.fillStyle = '#888'; ctx.font = '10px sans-serif'; ctx.fillText('20x', 2, 24); ctx.fillText('1x', 2, y(1) + 4); ctx.fillText('0.1x', 2, 104)
  })
  const coordinate = (event: { clientX: number; clientY: number }) => {
    const rect = canvas.current!.getBoundingClientRect(), canvasX = (event.clientX - rect.left) * 280 / rect.width, canvasY = (event.clientY - rect.top) * 120 / rect.height
    return { canvasX, canvasY, time: (canvasX - 20) / 240 * data.originalDuration, speed: Math.max(.1, Math.min(20, Math.exp(Math.log(20) - (canvasY - 20) / 80 * (Math.log(20) - Math.log(.1))))) }
  }
  const end = (cancelled = false, event?: { clientX: number; clientY: number }) => {
    const current = gesture.current
    if (!current) return
    gesture.current = undefined
    if (!cancelled && event) {
      const position = coordinate(event)
      if (current.id && !current.dragged) onChange(frames.filter(frame => frame.id !== current.id))
      else if (!current.id && Math.abs(event.clientX - current.downX) < 4 && Math.abs(event.clientY - current.downY) < 4 && position.canvasX >= 20 && position.canvasX <= 260 && position.canvasY >= 20 && position.canvasY <= 100) {
        const point: MediaProjectSpeedKeyframe = { id: crypto.randomUUID(), time: position.time, speed: position.speed, easing: 'ease-in-out' }
        onChange([...frames.filter(frame => Math.abs(frame.time - point.time) >= .001), point])
      }
    }
    onEndChange?.()
  }
  return <div className="media-project-speed-graph"><canvas ref={canvas} width={280} height={120} aria-label="速度曲线关键帧" onPointerDown={event => { if (disabled) return; const position = coordinate(event), hit = frames.find(frame => Math.abs(position.canvasX - x(frame.time)) < 10 && Math.abs(position.canvasY - y(frame.speed)) < 10); gesture.current = { id: hit?.id, downX: event.clientX, downY: event.clientY, dragged: false }; event.currentTarget.setPointerCapture?.(event.pointerId); onBeginChange?.() }} onPointerMove={event => { const current = gesture.current; if (!current?.id || disabled) return; const position = coordinate(event); if (Math.abs(event.clientX - current.downX) > 3 || Math.abs(event.clientY - current.downY) > 3) current.dragged = true; if (current.dragged) onChange(frames.map(frame => frame.id === current.id ? { ...frame, time: Math.max(0, Math.min(data.originalDuration, position.time)), speed: position.speed } : frame)) }} onPointerUp={event => end(false, event)} onPointerCancel={() => end(true)} onLostPointerCapture={() => end(true)} /><span>点击添加 · 拖动移动 · 点击关键帧删除</span></div>
}

export function MediaProjectSpeedPanel({ clip, disabled, currentMs, getCurrentMs, hasLinkedAudio, onChange, onSpeedChange, onBeginChange, onEndChange }: MediaProjectSpeedProps) {
  const speed = clip.speed ?? 1, data = mediaProjectSpeedData(clip)
  const [customSpeed, setCustomSpeed] = useState(String(speed))
  const [applyToAudio, setApplyToAudio] = useState(true)
  const [showRamping, setShowRamping] = useState(false)
  useEffect(() => { setCustomSpeed(String(speed)) }, [clip.id, speed])
  const change = (patch: { speed?: number; reversed?: boolean }, rampPatch?: Partial<MediaProjectSpeedRamp>, sync = false) => {
    if (disabled) return
    if (sync && onSpeedChange) onSpeedChange(patch, applyToAudio)
    else onChange(current => current.kind === 'text' || current.id !== clip.id ? current : updateMediaProjectSpeed(current, patch, rampPatch))
  }
  const commitCustomSpeed = () => { const value = parseFloat(customSpeed); if (Number.isFinite(value) && value >= .1 && value <= 100 && value !== speed) change({ speed: value }, undefined, true); else if (!Number.isFinite(value) || value < .1 || value > 100) setCustomSpeed(String(speed)) }
  const effective = mediaProjectSpeedEngine(clip).getEffectiveDuration() + data.freezeFrames.reduce((sum, frame) => sum + frame.duration, 0)
  const elapsed = (currentMs - clip.startMs) / 1000
  return <div className="media-project-speed-panel">
    <details className="media-project-speed-section" open><summary>速度与方向</summary><div>
      <div className="media-project-speed-presets">{SPEED_PRESETS.map(value => <button type="button" key={value} disabled={disabled} aria-label={`速度 ${value}×`} aria-pressed={speed === value} onClick={() => change({ speed: value }, undefined, true)}>{value}×</button>)}</div>
      <label className="media-project-speed-custom"><span>自定义速度</span><div><input aria-label="自定义速度" type="number" min={.1} max={100} step={.1} value={customSpeed} disabled={disabled} onChange={event => setCustomSpeed(event.target.value)} onBlur={commitCustomSpeed} onKeyDown={event => { if (event.key === 'Enter') commitCustomSpeed() }} /><span>×</span></div></label>
      <p>范围：0.1×（最慢）至 100×（最快）</p>
      {hasLinkedAudio && <label className="media-project-speed-toggle"><span>应用速度到音频</span><input type="checkbox" role="switch" aria-label="应用速度到音频" checked={applyToAudio} disabled={disabled} onChange={event => setApplyToAudio(event.target.checked)} /></label>}
      <button type="button" className="media-project-speed-action" aria-label="倒放素材" aria-pressed={Boolean(clip.reversed)} disabled={disabled} onClick={() => change({ reversed: !clip.reversed }, undefined, true)}>↶ {clip.reversed ? '已倒放' : '倒放素材'}</button>
      {speed < 1 && clip.kind === 'video' && <div className="media-project-speed-slowmo"><label className="media-project-speed-toggle"><span>平滑慢动作</span><input type="checkbox" role="switch" aria-label="平滑慢动作" checked={false} disabled readOnly /></label><p>光流插帧暂未支持；普通慢速播放可正常使用。</p></div>}
      {(speed !== 1 || clip.reversed) && <div className="media-project-speed-info">当前设置：{speed}×{clip.reversed ? ' · 已倒放' : ''}</div>}
    </div></details>
    <details className="media-project-speed-section"><summary>防抖 · 暂未支持</summary><div><label className="media-project-speed-toggle"><span>Stabilize</span><input type="checkbox" role="switch" aria-label="Stabilize" checked={false} disabled readOnly /></label><p>当前先保证基础变速与倒放，防抖暂缓接入。</p></div></details>
    <details className="media-project-speed-section"><summary>速度曲线</summary><div>
      <div className="media-project-speed-info">实际时长：{Math.floor(effective / 60)}:{(effective % 60).toFixed(2).padStart(5, '0')}</div>
      <label className="media-project-adjust-range"><span><span>播放速度</span><span>{speed.toFixed(2)}x</span></span><input type="range" aria-label="曲线播放速度" min={Math.log(CURVE_MIN_SPEED)} max={Math.log(CURVE_MAX_SPEED)} step={.01} value={Math.log(Math.min(CURVE_MAX_SPEED, speed))} disabled={disabled} onChange={event => change({ speed: Math.exp(Number(event.target.value)) })} /><span className="media-project-speed-scale"><span>0.1x</span><span>1x</span><span>20x</span></span></label>
      <div className="media-project-speed-presets is-curve">{CURVE_SPEED_PRESETS.map(value => <button type="button" key={value} disabled={disabled} aria-label={`曲线速度 ${value}x`} aria-pressed={Math.abs(speed - value) < .01} onClick={() => change({ speed: value })}>{value}x</button>)}</div>
      <div className="media-project-speed-pair"><button type="button" disabled={disabled} aria-pressed={Boolean(clip.reversed)} onClick={() => change({ reversed: !clip.reversed })}>倒放</button><button type="button" disabled={disabled} aria-pressed={data.pitchCorrection} onClick={() => change({}, { pitchCorrection: !data.pitchCorrection })}>音高修正</button></div>
      <div className="media-project-speed-curve-presets"><span>速度曲线预设</span><div>{SPEED_CURVE_PRESETS.map(preset => <button key={preset.id} type="button" disabled={disabled} title={preset.description} onClick={() => { change({}, { keyframes: preset.keyframes.map(frame => ({ ...frame, id: crypto.randomUUID(), time: frame.time * data.originalDuration })) }); setShowRamping(true) }}>{preset.name}</button>)}</div></div>
      <button type="button" className="media-project-speed-disclosure" aria-expanded={showRamping} onClick={() => setShowRamping(value => !value)}>⌄ 变速{data.keyframes.length ? ` · ${data.keyframes.length} 个关键帧` : ''}</button>
      {showRamping && <><SpeedCurveGraph data={data} speed={speed} disabled={disabled} onChange={keyframes => change({}, { keyframes })} onBeginChange={onBeginChange} onEndChange={onEndChange} /><div className="media-project-speed-points">{data.keyframes.map((frame, index) => <div key={frame.id}><span>#{index + 1}</span><span>{frame.time.toFixed(2)}s</span><span>{frame.speed.toFixed(2)}x</span><button type="button" aria-label={`删除速度关键帧 ${index + 1}`} disabled={disabled} onClick={() => change({}, { keyframes: data.keyframes.filter(point => point.id !== frame.id) })}>×</button></div>)}</div></>}
      <details><summary>定格{data.freezeFrames.length ? ` · ${data.freezeFrames.length}` : ''}</summary><button type="button" className="media-project-speed-action" disabled={disabled || elapsed < 0 || elapsed > clip.durationMs / 1000} onClick={() => { const time = ((getCurrentMs?.() ?? currentMs) - clip.startMs) / 1000; if (time >= 0 && time <= clip.durationMs / 1000) change({}, { freezeFrames: [...data.freezeFrames, { id: crypto.randomUUID(), sourceTime: mediaProjectSpeedEngine(clip).getSourceTimeAtPlaybackTime(time), startTime: time, duration: 2 }].sort((a, b) => a.startTime - b.startTime) }) }}>Ⅱ 在播放头处添加定格</button><div className="media-project-speed-points">{data.freezeFrames.map((frame, index) => <div key={frame.id}><span>{frame.startTime.toFixed(2)}s</span><span>持续 {frame.duration.toFixed(1)}s</span><button type="button" aria-label={`删除定格 ${index + 1}`} disabled={disabled} onClick={() => change({}, { freezeFrames: data.freezeFrames.filter(item => item.id !== frame.id) })}>×</button></div>)}</div></details>
      <button type="button" className="media-project-speed-action" disabled={disabled} onClick={() => change({ speed: 1, reversed: false }, { keyframes: [], freezeFrames: [] })}>↶ 重置速度与效果</button>
    </div></details>
  </div>
}
