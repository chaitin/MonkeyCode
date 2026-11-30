/**
 * [INPUT]: 读取工程时钟、当前窗口词表、源画幅及播放器回调。
 * [OUTPUT]: 提供画布与工程播放器的时码、进度、全屏、画幅选项与带原始详情的预览错误。
 * [POS]: 只在显示时格式化时间与单位；定位使用毫秒，画幅选择提交实际像素尺寸。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'
import { useVideoControlsIdle } from '@/shared/ui/VideoPlaybackControls'
import { type MediaProjectClock, useMediaProjectValue } from './media-project-clock'

/** 秒刻度显示整数，编辑读数截到十分之一秒，与播放头使用同一个毫秒值。 */
export function useMediaProjectTimecode() {
  const { i18n } = useTranslation()
  return useMemo(() => {
    const options = { minimumIntegerDigits: 2, useGrouping: false }
    const digits = new Intl.NumberFormat(i18n.language, options)
    const seconds = new Intl.NumberFormat(i18n.language, { ...options, minimumFractionDigits: 1, maximumFractionDigits: 1 })
    const minutes = (ms: number) => digits.format(Math.floor(ms / 60_000)) + ':'
    return {
      stamp: (ms: number) => minutes(ms) + digits.format(Math.floor(ms % 60_000 / 1000)),
      format: (ms: number) => minutes(ms) + seconds.format(Math.floor(ms % 60_000 / 100) / 10),
    }
  }, [i18n.language])
}

export function MediaProjectPreviewError({ label, detail, className }: { label: string; detail?: string; className?: string }) {
  const { t } = useTranslation()
  return <div role="alert" className={className}>{label}{detail && <details><summary>{t('errors.details')}</summary><bdi dir="auto">{detail}</bdi></details>}</div>
}

/** 播放位置只订阅播放推进：时间读数与进度条不再带着整个工作台一起重渲染。 */
export function MediaProjectProgress({ clock, durationMs, onSeek }: { clock: MediaProjectClock; durationMs: number; onSeek(value: number): void }) {
  const { t } = useTranslation()
  const { format } = useMediaProjectTimecode()
  const currentMs = useMediaProjectValue(clock)
  return <input aria-label={t('desktopWorkbench.mediaPlayer.position')} aria-valuetext={format(currentMs)} type="range" dir="ltr" min="0" max={Math.max(1, durationMs)} step="10" value={currentMs} onChange={event => onSeek(Number(event.target.value))} />
}

/** 读数与进度条分开订阅：设计稿把读数放在播放条左侧，进度条独占一行铺满。 */
export function MediaProjectTime({ clock, durationMs }: { clock: MediaProjectClock; durationMs: number }) {
  const { format } = useMediaProjectTimecode()
  const currentMs = useMediaProjectValue(clock)
  return <span className="media-project-player-time" dir="ltr">{format(currentMs)} / {format(durationMs)}</span>
}

/** 工程分辨率菜单的比例档位；实际尺寸仍写入工程，当前尺寸不在档位里时显示为自定义读数。 */
const MEDIA_PROJECT_RATIO_PRESETS = [
  { value: '16:9', width: 1920, height: 1080 },
  { value: '4:3', width: 1440, height: 1080 },
  { value: '2.35:1', width: 1920, height: 817 },
  { value: '2:1', width: 1920, height: 960 },
  { value: '1.85:1', width: 1920, height: 1038 },
  { value: '9:16', width: 1080, height: 1920 },
  { value: '3:4', width: 1080, height: 1440 },
  { value: '5.8-inch', width: 1080, height: 2160 },
  { value: '1:1', width: 1080, height: 1080 },
  { value: '1:2', width: 1080, height: 2160 },
] as const

export function mediaProjectRatioMarkSize(width: number, height: number, maxWidth = 28, maxHeight = 26) {
  const safeWidth = Math.max(1, width)
  const safeHeight = Math.max(1, height)
  const scale = Math.min(maxWidth / safeWidth, maxHeight / safeHeight)
  return { width: safeWidth * scale, height: safeHeight * scale }
}

function MediaProjectRatioMark({ width, height, maxWidth = 28, maxHeight = 26 }: { width: number; height: number; maxWidth?: number; maxHeight?: number }) {
  // 示例框按选项的真实宽高比等比缩放，1:1、横屏和竖屏都与文字一致。
  const mark = mediaProjectRatioMarkSize(width, height, maxWidth, maxHeight)
  return <span className="media-project-ratio-mark" style={mark} aria-hidden="true" />
}

export function MediaProjectRatioMenu({ original, locked, size, onSizeChange }: { original: { width: number; height: number }; locked?: boolean; size: { width: number; height: number }; onSizeChange?(value: { width: number; height: number }): void }) {
  const { t, i18n } = useTranslation()
  const selected = MEDIA_PROJECT_RATIO_PRESETS.find(preset => preset.width === size.width && preset.height === size.height)
  const apply = (width: number, height: number) => onSizeChange?.({ width, height })
  return <DropdownMenu>
    <DropdownMenuTrigger className="media-project-ratio-trigger" aria-label={t('desktopWorkbench.mediaPlayer.resolution')} title={t('desktopWorkbench.mediaPlayer.resolution')} disabled={locked || !onSizeChange}>
      <MediaProjectRatioMark width={size.width} height={size.height} maxWidth={13} maxHeight={9} />
      <bdi dir="ltr">{size.width.toLocaleString(i18n.language, { useGrouping: false })}:{size.height.toLocaleString(i18n.language, { useGrouping: false })}</bdi>
    </DropdownMenuTrigger>
    <DropdownMenuContent className="media-project-ratio-menu" align="end" side="top" sideOffset={8} onPointerDown={event => event.stopPropagation()}>
      <DropdownMenuItem onClick={() => apply(original.width, original.height)}>{t('desktopWorkbench.mediaPlayer.originalSize')}</DropdownMenuItem>
      <DropdownMenuItem onClick={() => apply(size.width, size.height)}>{t('desktopWorkbench.mediaPlayer.currentSize')}</DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuRadioGroup value={selected?.value ?? ''} onValueChange={value => {
        const preset = MEDIA_PROJECT_RATIO_PRESETS.find(item => item.value === value)
        if (preset) apply(preset.width, preset.height)
      }}>
        {MEDIA_PROJECT_RATIO_PRESETS.map((preset, index) => <Fragment key={preset.value}>
          {index === 5 && <DropdownMenuSeparator />}
          <DropdownMenuRadioItem value={preset.value} className={`media-project-ratio-option${selected?.value === preset.value ? ' is-selected' : ''}`}>
            <span>{preset.value === '5.8-inch' ? t('desktopWorkbench.mediaPlayer.screen58') : <bdi dir="ltr">{preset.value}</bdi>}</span>
            <MediaProjectRatioMark width={preset.width} height={preset.height} />
          </DropdownMenuRadioItem>
        </Fragment>)}
      </DropdownMenuRadioGroup>
    </DropdownMenuContent>
  </DropdownMenu>
}

export function MediaProjectVideoControls({ clock, durationMs, playing, muted, visible, onSeek, onToggle, onMute }: { clock: MediaProjectClock; durationMs: number; playing: boolean; muted: boolean; visible: boolean; onSeek(value: number): void; onToggle(): void; onMute(): void }) {
  const { t } = useTranslation()
  const { stamp } = useMediaProjectTimecode()
  const controls = useRef<HTMLDivElement>(null)
  const currentMs = useMediaProjectValue(clock)
  const [fullscreen, setFullscreen] = useState(false)
  const [fullscreenError, setFullscreenError] = useState(false)
  const idle = useVideoControlsIdle(controls, playing, visible, fullscreen)
  useEffect(() => {
    const sync = () => setFullscreen(Boolean(document.fullscreenElement?.contains(controls.current)))
    document.addEventListener('fullscreenchange', sync)
    return () => document.removeEventListener('fullscreenchange', sync)
  }, [])
  return <div ref={controls} className="video-playback-controls" hidden={idle || !visible && !fullscreen} role="group" aria-label={t('video.controls.group')} onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()} onKeyUp={event => event.stopPropagation()}>
    <div className="video-playback-row">
      <button type="button" aria-label={t(playing ? 'desktopWorkbench.mediaPlayer.pause' : 'desktopWorkbench.mediaPlayer.play')} disabled={!durationMs} onClick={onToggle}><svg viewBox="0 0 24 24" aria-hidden="true"><path className="video-playback-solid" d={playing ? 'M6 4h4v16H6zM14 4h4v16h-4z' : 'm7 3 14 9-14 9Z'} /></svg></button>
      <span className="video-playback-time" dir="ltr">{stamp(currentMs)} / {stamp(durationMs)}</span>
      <span className="video-playback-spacer" />
      <button type="button" aria-label={t(muted ? 'video.controls.unmute' : 'video.controls.mute')} aria-pressed={muted} disabled={!durationMs} onClick={onMute}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m11 3-6 5H2v8h3l6 5Z" />{muted ? <path d="m16 8 6 8m0-8-6 8" /> : <path d="M15 7a7 7 0 0 1 0 10m4-13a11 11 0 0 1 0 16" />}</svg></button>
      <button type="button" aria-label={t(fullscreen ? 'video.controls.exitFullscreen' : 'video.controls.fullscreen')} onClick={async () => {
        setFullscreenError(false)
        try {
          if (fullscreen) await document.exitFullscreen()
          else await controls.current?.closest<HTMLElement>('.media-project-player')?.requestFullscreen()
        } catch { setFullscreenError(true) }
      }}><svg viewBox="0 0 24 24" aria-hidden="true"><path d={fullscreen ? 'M9 2v7H2m13-7v7h7M2 15h7v7m6 0v-7h7' : 'M8 2H2v6m14-6h6v6M2 16v6h6m14-6v6h-6'} /></svg></button>
    </div>
    <input className="video-playback-progress" aria-label={t('desktopWorkbench.mediaPlayer.position')} aria-valuetext={stamp(currentMs)} type="range" dir="ltr" min="0" max={Math.max(1, durationMs)} step="10" value={currentMs} disabled={!durationMs} style={{ '--video-progress': `${durationMs ? currentMs / durationMs * 100 : 0}%` } as CSSProperties} onChange={event => onSeek(Number(event.target.value))} />
    {fullscreenError && <span className="video-playback-error" role="alert">{t('video.controls.fullscreenFailed')}</span>}
  </div>
}
