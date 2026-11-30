/**
 * [INPUT]: 依赖文件协调器、当前窗口词表、调色参数、LUT 与 GPU 渲染器。
 * [OUTPUT]: 提供调色视频预览、对照和颜色参数确认。
 * [POS]: 视频调色交互层；保留原片，预览关闭释放素材代理。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { VideoCanvasNode, VideoColorGrading } from '@monkeyai/protocol'
import { Cancel01Icon, Upload01Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@monkeyai/ui/components/dialog'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import { connect } from '@/services/acp'
import { clientFiles } from '@/services/acp/files'
import { COLOR_GROUPS, ColorGradingError, colorGradingFailure, DEFAULT_COLOR_GRADING, LUT_PRESET_KEYS, LUT_PRESETS, matchingLutPreset, hasColorGrading, parseCubeLut, presetLut, type ColorParameter } from './color-grading'
import { ColorGradingRenderer } from './color-grading-renderer'
import './video-color.css'
import { VideoPlaybackControls, autoplayPreviewMedia, videoPlaybackBounds } from '@/shared/ui/VideoPlaybackControls'

function GradingMessage({ error }: { error: ColorGradingError }) {
  const { t } = useTranslation()
  return <>{t('grading.errors.' + error.reason)}{error.detail && <details><summary>{t('errors.details')}</summary><bdi dir="auto">{error.detail}</bdi></details>}</>
}

export function ColorGradedVideo({ url, grading, startMs = 0, endMs, durationMs, controlsVisible = true, controlsLayout = 'overlay', autoPlay = false, onBeforePlay, onError, onReady, children }: {
  url: string; grading?: VideoColorGrading | null; startMs?: number; endMs?: number; durationMs?: number
  controlsVisible?: boolean; controlsLayout?: 'overlay' | 'inline'; autoPlay?: boolean; onBeforePlay?(media: HTMLVideoElement): void; onError?(error: ColorGradingError): void; onReady?(): void; children?: ReactNode
}) {
  const { t } = useTranslation()
  const video = useRef<HTMLVideoElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<ColorGradingError>()
  const [aspect, setAspect] = useState(16 / 9)
  const draft = useRef(grading)
  draft.current = grading
  const callbacks = useRef({ onError, onReady })
  callbacks.current = { onError, onReady }
  const draw = useRef<() => void>(() => {})
  const active = hasColorGrading(grading)
  const bounds = (media: HTMLVideoElement) => videoPlaybackBounds(media, startMs, endMs, durationMs)

  useEffect(() => {
    const media = video.current, target = canvas.current
    if (!media || !target) return
    let renderer: ColorGradingRenderer | undefined, frame = 0, stopped = false, initialized = false
    const fail = (issue: ColorGradingError) => { setError(issue); callbacks.current.onError?.(issue) }
    const render = () => {
      if (media.readyState < 2 || !media.videoWidth) return
      try {
        if (hasColorGrading(draft.current)) {
          renderer ??= new ColorGradingRenderer(target)
          renderer.render(media, media.videoWidth, media.videoHeight, draft.current!, media.currentTime, 1280)
        }
        if (!initialized) { initialized = true; setReady(true); callbacks.current.onReady?.() }
      } catch (error) { stopped = true; fail(colorGradingFailure(error, 'preview')) }
    }
    // 调色时视频不参与合成，requestVideoFrameCallback 会在 1 秒内不再回调，画面就此停住。播放期间改用动画帧采样。
    const tick = () => {
      if (stopped) return
      if (!media.paused || !initialized) render()
      if (!media.paused) frame = requestAnimationFrame(tick)
    }
    const onPlay = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(tick) }
    setReady(false)
    setError(undefined)
    draw.current = render
    media.addEventListener('loadeddata', render)
    media.addEventListener('seeked', render)
    media.addEventListener('play', onPlay)
    tick()
    return () => {
      stopped = true
      cancelAnimationFrame(frame)
      media.removeEventListener('loadeddata', render)
      media.removeEventListener('seeked', render)
      media.removeEventListener('play', onPlay)
      draw.current = () => {}
      renderer?.dispose()
    }
  }, [url])
  useEffect(() => { draw.current() }, [grading])

  return <div className="video-color-player">
    <div className="video-color-picture" style={{ aspectRatio: aspect }}>
      <video ref={video} src={url} crossOrigin="anonymous" playsInline preload="auto" className={active && ready && !error ? 'is-texture-source' : undefined}
        onLoadedMetadata={event => {
          const media = event.currentTarget
          if (media.videoWidth && media.videoHeight) setAspect(media.videoWidth / media.videoHeight)
          const { start } = bounds(media)
          if (media.paused && media.currentTime < start) media.currentTime = start
          if (autoPlay) autoplayPreviewMedia(media)
        }}
        onError={() => { const issue = new ColorGradingError('read'); setError(issue); callbacks.current.onError?.(issue) }}
        onPlay={event => {
          const media = event.currentTarget
          if (media.dataset.hoverPreviewActive !== 'true' && media.dataset.hoverPreviewStarting !== 'true') media.dataset.userPlayback = 'true'
          const { start, end } = bounds(media)
          if (media.currentTime < start || end > start && media.currentTime >= end) media.currentTime = start
        }}
        onPause={event => { const media = event.currentTarget; if (media.dataset.hoverPreviewActive !== 'true' && media.dataset.hoverHandoff !== 'true') delete media.dataset.userPlayback }}
        onTimeUpdate={event => {
          const media = event.currentTarget
          const { start, end } = bounds(media)
          if (end > start && media.currentTime >= end) { media.currentTime = start; if (media.dataset.hoverPreviewActive !== 'true') media.pause() }
        }}
        onEnded={() => {
          const media = video.current
          if (!media) return
          media.currentTime = bounds(media).start
          if (media.dataset.hoverPreviewActive === 'true') void media.play().catch(() => {})
        }}
      />
      <canvas ref={canvas} className="video-color-output" hidden={!active || !ready || Boolean(error)} aria-label={t('grading.ui.preview')} />
      {children}
      {error ? <div className="video-color-player-message" role="alert"><GradingMessage error={error} /></div> : !ready && <span className="video-color-player-message" role="status">{t('grading.ui.loading')}</span>}
    </div>
    <VideoPlaybackControls video={video} source={url} visible={controlsVisible} layout={controlsLayout} disabled={!ready || Boolean(error)} startMs={startMs} endMs={endMs} durationMs={durationMs} onBeforePlay={onBeforePlay} />
  </div>
}

function ColorSlider({ name, label, value, min = -100, disabled = false, onChange }: { name: ColorParameter; label: string; value: number; min?: number; disabled?: boolean; onChange(value: number): void }) {
  const { i18n } = useTranslation()
  return <label className="video-color-slider"><span><span>{label}</span><output htmlFor={`color-${name}`}>{value.toLocaleString(i18n.language)}</output></span><input id={`color-${name}`} aria-label={label} type="range" min={min} max="100" step="1" value={value} disabled={disabled} onDoubleClick={() => onChange(name === 'lutIntensity' ? 100 : 0)} onChange={event => onChange(Number(event.target.value))} /></label>
}

export function VideoColorDialog({ sessionId, designPath, node, onClose, onConfirm }: { sessionId: string; designPath: string; node: VideoCanvasNode; onClose(): void; onConfirm(grading: VideoColorGrading | null, source: string | undefined): Promise<void> }) {
  const { t } = useTranslation()
  const originalSource = useRef(node.source)
  const [draft, setDraft] = useState<VideoColorGrading>(() => ({ ...DEFAULT_COLOR_GRADING, ...node.colorGrading }))
  const [url, setUrl] = useState<string>()
  const [error, setError] = useState<ColorGradingError>()
  const [ready, setReady] = useState(false)
  const [previewError, setPreviewError] = useState(false)
  const [compare, setCompare] = useState(false)
  const [saving, setSaving] = useState(false)
  const [importing, setImporting] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const importSequence = useRef(0)
  useEffect(() => {
    let active = true, resourceUrl: string | undefined
    void connect().then(agent => clientFiles.resourceUrl(agent, { sessionId, path: `${designPath}/${originalSource.current}` }))
      .then(value => { if (active) { resourceUrl = value; setUrl(value) } else clientFiles.releaseResource(value) }).catch(() => { if (active) setError(new ColorGradingError('source')) })
    return () => { active = false; if (resourceUrl) clientFiles.releaseResource(resourceUrl); importSequence.current++ }
  }, [designPath, sessionId])
  const update = (key: ColorParameter, value: number) => setDraft(current => ({ ...current, [key]: value }))
  const preset = useMemo(() => matchingLutPreset(draft.lut), [draft.lut])
  const lutValue = preset ?? (draft.lut ? 'imported' : 'none')
  const lutLabel = preset ? t('grading.presets.' + LUT_PRESET_KEYS[preset]) : draft.lut?.name ?? t('grading.ui.none')
  const selectLut = (value: string | null) => {
    if (!value || value === 'none') setDraft(current => ({ ...current, lut: undefined }))
    else if (value !== 'imported') {
      const lut = presetLut(value)
      if (lut) setDraft(current => ({ ...current, lut, lutIntensity: current.lut ? current.lutIntensity : 100 }))
    }
  }
  const importLut = async (file?: File) => {
    if (!file) return
    const sequence = ++importSequence.current
    setImporting(true)
    try {
      if (!/\.cube$/i.test(file.name)) throw new ColorGradingError('extension')
      if (file.size > 12 * 1024 * 1024) throw new ColorGradingError('tooLarge')
      const lut = parseCubeLut(await file.text(), file.name)
      if (sequence !== importSequence.current) return
      setDraft(current => ({ ...current, lut, lutIntensity: 100 }))
      setError(undefined)
    } catch (error) {
      if (sequence === importSequence.current) setError(colorGradingFailure(error, 'import'))
    } finally { if (sequence === importSequence.current) setImporting(false) }
  }
  return <Dialog open onOpenChange={open => { if (!open && !saving) onClose() }}>
    <DialogContent className="video-color-dialog" showCloseButton={false} onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
      <header className="video-color-header"><div><DialogTitle>{t('grading.ui.title')} <span>— <bdi>{node.title || t('canvasResults.video')}</bdi></span></DialogTitle><DialogDescription className="sr-only">{t('grading.ui.description')}</DialogDescription></div><button type="button" aria-label={t('grading.ui.close')} disabled={saving} onClick={onClose}><HugeiconsIcon icon={Cancel01Icon} size={18} /></button></header>
      <div className="video-color-body">
        <div className="video-color-preview">{url ? <ColorGradedVideo url={url} controlsLayout="inline" grading={compare ? null : draft} startMs={node.trimStartMs} endMs={node.trimEndMs} durationMs={node.durationMs} onReady={() => setReady(true)} onError={message => { setPreviewError(true); setError(message) }} /> : <div className="video-color-unavailable">{error ? <GradingMessage error={error} /> : t('grading.ui.loading')}</div>}{compare && <span className="video-color-original">{t('grading.ui.original')}</span>}</div>
        <aside className="video-color-panel" aria-label={t('grading.ui.parameters')} aria-busy={importing}>
          <fieldset disabled={saving}>
            <section className="video-color-group"><h3>{t('grading.ui.lut')}</h3><div className="video-color-lut-row"><Select value={lutValue} onValueChange={selectLut}>
              <SelectTrigger aria-label={t('grading.ui.lut')} className="video-color-lut-select"><SelectValue><bdi>{lutLabel}</bdi></SelectValue></SelectTrigger><SelectContent className="video-color-lut-menu" align="start" alignItemWithTrigger={false} onWheel={event => event.stopPropagation()}><SelectItem value="none">{t('grading.ui.none')}</SelectItem>{lutValue === 'imported' && draft.lut && <SelectItem value="imported"><bdi>{draft.lut.name}</bdi></SelectItem>}<SelectGroup><SelectLabel>{t('grading.ui.presets')}</SelectLabel>{LUT_PRESETS.map(name => <SelectItem key={name} value={name}>{t('grading.presets.' + LUT_PRESET_KEYS[name])}</SelectItem>)}</SelectGroup></SelectContent>
            </Select><button type="button" disabled={importing} onClick={() => fileInput.current?.click()}><HugeiconsIcon icon={Upload01Icon} size={15} />{t(importing ? 'grading.ui.importing' : 'grading.ui.import')}</button><input ref={fileInput} type="file" accept=".cube" aria-label={t('grading.ui.importFile')} hidden onChange={event => { void importLut(event.target.files?.[0]); event.target.value = '' }} /></div><ColorSlider name="lutIntensity" label={t('grading.controls.lutIntensity')} min={0} value={draft.lutIntensity} disabled={!draft.lut} onChange={value => update('lutIntensity', value)} /></section>
            {COLOR_GROUPS.map(group => <section className="video-color-group" key={group.key}><h3>{t('grading.controls.' + group.key)}</h3>{group.controls.map(control => <ColorSlider key={control.key} name={control.key} label={t('grading.controls.' + control.key)} min={control.min} value={draft[control.key]} onChange={value => update(control.key, value)} />)}</section>)}
          </fieldset>
        </aside>
      </div>
      <footer className="video-color-footer"><div className="video-color-error" role={error ? 'alert' : undefined}>{error ? <GradingMessage error={error} /> : t('grading.ui.sliderHint')}</div><button type="button" disabled={saving || importing} onClick={() => { setDraft({ ...DEFAULT_COLOR_GRADING }); setCompare(false); setError(undefined) }}>{t('grading.ui.reset')}</button><button type="button" aria-pressed={compare} onClick={() => setCompare(value => !value)}>{t('grading.ui.compare')}</button><button type="button" disabled={saving} onClick={onClose}>{t('grading.ui.cancel')}</button><button type="button" className="is-primary" disabled={saving || importing || !ready || previewError} onClick={async () => {
        setSaving(true)
        setError(undefined)
        try { await onConfirm(hasColorGrading(draft) || draft.lut ? draft : null, originalSource.current) }
        catch (error) { setError(colorGradingFailure(error, 'save')) }
        finally { setSaving(false) }
      }}>{t(saving ? 'grading.ui.saving' : 'grading.ui.apply')}</button></footer>
    </DialogContent>
  </Dialog>
}
