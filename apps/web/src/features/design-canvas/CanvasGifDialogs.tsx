/**
 * [INPUT]: 读取 GIF 帧数、时长、执行端支持的区间上限和当前桌面语言。
 * [OUTPUT]: 选择展开为新时间轴的起点，或确认把 GIF 动画帧追加到已有序列。
 * [POS]: 选区以毫秒表示。切换语言只更新读数；由画布在用户确认后提交。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { GIF_INTERVAL_MS, IMAGE_SEQUENCE_MAX_FRAMES } from './image-sequence'

interface DialogActions { busy: boolean; onClose(): void }

export function GifIntervalDialog({ frames, durationMs, maxDurationMs, busy, onClose, onConfirm }: DialogActions & {
  frames: number; durationMs: number; maxDurationMs: number; onConfirm(startMs: number): void
}) {
  const { t, i18n } = useTranslation()
  const [startMs, setStartMs] = useState(0)
  const seconds = useMemo(() => new Intl.NumberFormat(i18n.language, { style: 'unit', unit: 'second', maximumFractionDigits: 2 }), [i18n.language])
  const time = (ms: number) => seconds.format(ms / 1000)
  const close = () => { if (!busy) onClose() }
  return <div className="video-trim-backdrop" role="presentation" onPointerDown={event => { if (event.target === event.currentTarget) close() }}>
    <section className="video-trim-dialog gif-timeline-dialog" lang={i18n.language} role="dialog" aria-modal="true" aria-labelledby="gif-timeline-title" aria-describedby="gif-timeline-hint"
      onPointerDown={event => event.stopPropagation()} onKeyDown={event => { event.stopPropagation(); if (event.key === 'Escape') close() }}>
      <header><div><h2 id="gif-timeline-title">{t('videoEdit.importFrames.range')}</h2>
        <p id="gif-timeline-hint">{t('videoEdit.importFrames.rangeHint', { frames, duration: time(durationMs), limit: time(maxDurationMs) })}</p>
      </div><button type="button" aria-label={t('videoEdit.importFrames.close')} disabled={busy} onClick={close}>×</button></header>
      <div className="gif-timeline-range">
        <label htmlFor="gif-timeline-start"><span>{t('videoEdit.startTime')}</span><strong>{time(startMs)}</strong></label>
        <input id="gif-timeline-start" autoFocus dir="ltr" type="range" aria-label={t('videoEdit.importFrames.start')} aria-valuetext={time(startMs)}
          min="0" max={Math.max(0, durationMs - maxDurationMs)} step="100" value={startMs} disabled={busy} onChange={event => setStartMs(event.currentTarget.valueAsNumber)} />
        <div dir="ltr"><bdi>{time(0)}</bdi><bdi>{t('videoEdit.importFrames.end', { time: time(Math.min(durationMs, startMs + maxDurationMs)) })}</bdi><bdi>{time(durationMs)}</bdi></div>
      </div>
      <footer><button type="button" disabled={busy} onClick={close}>{t('common.cancel')}</button>
        <button type="button" className="is-primary" disabled={busy} onClick={() => onConfirm(startMs)}>{t(busy ? 'videoEdit.importFrames.extracting' : 'videoEdit.importFrames.extract')}</button></footer>
    </section>
  </div>
}

export function GifAppendDialog({ busy, onClose, onConfirm }: DialogActions & { onConfirm(): void }) {
  const { t, i18n } = useTranslation()
  const limit = new Intl.NumberFormat(i18n.language, { style: 'unit', unit: 'second' }).format(GIF_INTERVAL_MS / 1000)
  const close = () => { if (!busy) onClose() }
  return <div className="video-trim-backdrop" role="presentation" onPointerDown={event => { if (event.target === event.currentTarget) close() }}>
    <section className="video-trim-dialog image-sequence-gif-dialog" lang={i18n.language} role="dialog" aria-modal="true" aria-labelledby="sequence-gif-title" aria-describedby="sequence-gif-hint sequence-gif-limits"
      onPointerDown={event => event.stopPropagation()} onKeyDown={event => { event.stopPropagation(); if (event.key === 'Escape') close() }}>
      <header><div><h2 id="sequence-gif-title">{t('videoEdit.importFrames.ask')}</h2><p id="sequence-gif-hint">{t('videoEdit.importFrames.explain')}</p></div></header>
      <p id="sequence-gif-limits" className="image-sequence-gif-description">{t('videoEdit.importFrames.limits', { limit, max: IMAGE_SEQUENCE_MAX_FRAMES })}</p>
      <footer><button type="button" autoFocus disabled={busy} onClick={close}>{t('common.cancel')}</button>
        <button type="button" className="is-primary" disabled={busy} onClick={onConfirm}>{t(busy ? 'videoEdit.importFrames.extracting' : 'videoEdit.importFrames.addFrames')}</button></footer>
    </section>
  </div>
}
