/**
 * [INPUT]: 依赖文件协调器、颜色参数、LUT 和画面渲染器。
 * [OUTPUT]: 提供调色视频预览、对照和颜色参数确认。
 * [POS]: 视频调色交互层；保留原片，预览关闭释放素材代理。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { VideoCanvasNode, VideoColorGrading } from '@monkeyai/protocol'
import { Cancel01Icon, Upload01Icon } from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@monkeyai/ui/components/dialog'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import { connect } from '@/services/acp'
import { clientFiles } from '@/services/acp/files'
import { COLOR_GROUPS, DEFAULT_COLOR_GRADING, LUT_PRESETS, hasColorGrading, parseCubeLut, presetLut, type ColorParameter } from './color-grading'
import { ColorGradingRenderer } from './color-grading-renderer'
import './video-color.css'
import { VideoPlaybackControls, autoplayPreviewMedia, videoPlaybackBounds } from '@/shared/ui/VideoPlaybackControls'

export function ColorGradedVideo({ url, grading, startMs = 0, endMs, durationMs, controlsVisible = true, controlsLayout = 'overlay', autoPlay = false, onBeforePlay, onError, onReady, children }: {
  url: string; grading?: VideoColorGrading | null; startMs?: number; endMs?: number; durationMs?: number
  controlsVisible?: boolean; controlsLayout?: 'overlay' | 'inline'; autoPlay?: boolean; onBeforePlay?(media: HTMLVideoElement): void; onError?(message: string): void; onReady?(): void; children?: ReactNode
}) {
  const video = useRef<HTMLVideoElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState('')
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
    const fail = (message: string) => { setError(message); callbacks.current.onError?.(message) }
    const render = () => {
      if (media.readyState < 2 || !media.videoWidth) return
      try {
        if (hasColorGrading(draft.current)) {
          renderer ??= new ColorGradingRenderer(target)
          renderer.render(media, media.videoWidth, media.videoHeight, draft.current!, media.currentTime, 1280)
        }
        if (!initialized) { initialized = true; setReady(true); callbacks.current.onReady?.() }
      } catch (error) { stopped = true; fail(error instanceof Error ? error.message : '调色预览失败') }
    }
    // 调色时视频不参与合成，requestVideoFrameCallback 会在 1 秒内不再回调，画面就此停住。播放期间改用动画帧采样。
    const tick = () => {
      if (stopped) return
      if (!media.paused || !initialized) render()
      if (!media.paused) frame = requestAnimationFrame(tick)
    }
    const onPlay = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(tick) }
    setReady(false)
    setError('')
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
        onError={() => { const message = '视频加载失败，请重新打开调色工具'; setError(message); callbacks.current.onError?.(message) }}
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
      <canvas ref={canvas} className="video-color-output" hidden={!active || !ready || Boolean(error)} aria-label="调色视频预览" />
      {children}
      {error ? <span className="video-color-player-message" role="alert">{error}</span> : !ready && <span className="video-color-player-message" role="status">视频加载中…</span>}
    </div>
    <VideoPlaybackControls video={video} source={url} visible={controlsVisible} layout={controlsLayout} disabled={!ready || Boolean(error)} startMs={startMs} endMs={endMs} durationMs={durationMs} onBeforePlay={onBeforePlay} />
  </div>
}

function ColorSlider({ name, label, value, min = -100, disabled = false, onChange }: { name: ColorParameter; label: string; value: number; min?: number; disabled?: boolean; onChange(value: number): void }) {
  return <label className="video-color-slider"><span><span>{label}</span><output htmlFor={`color-${name}`}>{value}</output></span><input id={`color-${name}`} aria-label={label} type="range" min={min} max="100" step="1" value={value} disabled={disabled} onDoubleClick={() => onChange(name === 'lutIntensity' ? 100 : 0)} onChange={event => onChange(Number(event.target.value))} /></label>
}

export function VideoColorDialog({ sessionId, designPath, node, onClose, onConfirm }: { sessionId: string; designPath: string; node: VideoCanvasNode; onClose(): void; onConfirm(grading: VideoColorGrading | null, source: string | undefined): Promise<void> }) {
  const originalSource = useRef(node.source)
  const [draft, setDraft] = useState<VideoColorGrading>(() => ({ ...DEFAULT_COLOR_GRADING, ...node.colorGrading }))
  const [url, setUrl] = useState<string>()
  const [error, setError] = useState('')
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
      .then(value => { if (active) { resourceUrl = value; setUrl(value) } else clientFiles.releaseResource(value) }).catch(() => { if (active) setError('无法读取视频文件') })
    return () => { active = false; if (resourceUrl) clientFiles.releaseResource(resourceUrl); importSequence.current++ }
  }, [designPath, sessionId])
  const update = (key: ColorParameter, value: number) => setDraft(current => ({ ...current, [key]: value }))
  const lutValue = !draft.lut ? 'none' : LUT_PRESETS.includes(draft.lut.name as (typeof LUT_PRESETS)[number]) ? draft.lut.name : 'imported'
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
      if (!/\.cube$/i.test(file.name)) throw new Error('请选择 .cube 格式的 3D LUT')
      if (file.size > 12 * 1024 * 1024) throw new Error('LUT 文件不能超过 12 MB')
      const lut = parseCubeLut(await file.text(), file.name)
      if (sequence !== importSequence.current) return
      setDraft(current => ({ ...current, lut, lutIntensity: 100 }))
      setError('')
    } catch (error) {
      if (sequence === importSequence.current) setError(error instanceof Error ? error.message : '导入 LUT 失败')
    } finally { if (sequence === importSequence.current) setImporting(false) }
  }
  return <Dialog open onOpenChange={open => { if (!open && !saving) onClose() }}>
    <DialogContent className="video-color-dialog" showCloseButton={false} onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
      <header className="video-color-header"><div><DialogTitle>调色 <span>— {node.title || '视频'}</span></DialogTitle><DialogDescription className="sr-only">调整右侧参数实时预览，应用后保留原始视频，可随时撤销。</DialogDescription></div><button type="button" aria-label="关闭调色" disabled={saving} onClick={onClose}><HugeiconsIcon icon={Cancel01Icon} size={18} /></button></header>
      <div className="video-color-body">
        <div className="video-color-preview">{url ? <ColorGradedVideo url={url} controlsLayout="inline" grading={compare ? null : draft} startMs={node.trimStartMs} endMs={node.trimEndMs} durationMs={node.durationMs} onReady={() => setReady(true)} onError={message => { setPreviewError(true); setError(message) }} /> : <div className="video-color-unavailable">{error || '视频加载中…'}</div>}{compare && <span className="video-color-original">原片</span>}</div>
        <aside className="video-color-panel" aria-label="调色参数" aria-busy={importing}>
          <fieldset disabled={saving}>
            <section className="video-color-group"><h3>调色配方（LUT）</h3><div className="video-color-lut-row"><Select value={lutValue} onValueChange={selectLut}>
              <SelectTrigger aria-label="调色配方（LUT）" className="video-color-lut-select"><SelectValue>{draft.lut?.name ?? '无'}</SelectValue></SelectTrigger><SelectContent className="video-color-lut-menu" align="start" alignItemWithTrigger={false} onWheel={event => event.stopPropagation()}><SelectItem value="none">无</SelectItem>{lutValue === 'imported' && draft.lut && <SelectItem value="imported">{draft.lut.name}</SelectItem>}<SelectGroup><SelectLabel>预设</SelectLabel>{LUT_PRESETS.map(name => <SelectItem key={name} value={name}>{name}</SelectItem>)}</SelectGroup></SelectContent>
            </Select><button type="button" disabled={importing} onClick={() => fileInput.current?.click()}><HugeiconsIcon icon={Upload01Icon} size={15} />{importing ? '导入中' : '导入'}</button><input ref={fileInput} type="file" accept=".cube" aria-label="导入 LUT 文件" hidden onChange={event => { void importLut(event.target.files?.[0]); event.target.value = '' }} /></div><ColorSlider name="lutIntensity" label="强度" min={0} value={draft.lutIntensity} disabled={!draft.lut} onChange={value => update('lutIntensity', value)} /></section>
            {COLOR_GROUPS.map(group => <section className="video-color-group" key={group.title}><h3>{group.title}</h3>{group.controls.map(control => <ColorSlider key={control.key} name={control.key} label={control.label} min={control.min} value={draft[control.key]} onChange={value => update(control.key, value)} />)}</section>)}
          </fieldset>
        </aside>
      </div>
      <footer className="video-color-footer"><span className="video-color-error" role={error ? 'alert' : undefined}>{error || '双击滑杆可重置单项参数'}</span><button type="button" disabled={saving || importing} onClick={() => { setDraft({ ...DEFAULT_COLOR_GRADING }); setCompare(false); setError('') }}>重置</button><button type="button" aria-pressed={compare} onClick={() => setCompare(value => !value)}>对比原片</button><button type="button" disabled={saving} onClick={onClose}>取消</button><button type="button" className="is-primary" disabled={saving || importing || !ready || previewError} onClick={async () => {
        setSaving(true)
        setError('')
        try { await onConfirm(hasColorGrading(draft) || draft.lut ? draft : null, originalSource.current) }
        catch (error) { setError(error instanceof Error ? error.message : '保存调色失败') }
        finally { setSaving(false) }
      }}>{saving ? '保存中…' : '应用'}</button></footer>
    </DialogContent>
  </Dialog>
}
