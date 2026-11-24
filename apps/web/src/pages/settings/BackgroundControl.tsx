/**
 * [INPUT]: 本机背景偏好、图片处理入口与设置文案。
 * [OUTPUT]: 上传、更换、在大图工具栏顺时针旋转静图、删除背景、可放大的缩略图和界面透明度/模糊调节；静图内嵌保存，动图和视频另存本机并循环播放。说明收成一句，格式和大小跟在按钮旁。
 * [POS]: 外观设置的自定义背景区域，图片仅在本机处理和持久化。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { DEFAULT_BACKGROUND_OPTIONS, parseWallpaperRef, type CustomBackground } from '@monkeyai/host-bridge'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog } from '@monkeyai/ui/components/dialog'
import { usePrefs } from '@/shared/prefs/store'
import { BACKGROUND_FILE_ACCEPT, prepareBackground } from '@/shared/theme/background-image'
import { deleteWallpaper, saveWallpaper, useWallpaperSource } from '@/shared/theme/wallpaper-store'
import { acquireTurnedImage } from '@/shared/theme/wallpaper-rotation'
import { ZoomViewer } from '@/shared/ui/ZoomViewer'

type Option = 'opacity' | 'blur'

function BackgroundSlider({ label, value, max, disabled, valueText, preview, commit }: {
  label: string; value: number; max: number; disabled: boolean; valueText: string
  preview(value: number): void; commit(value: number): void
}) {
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const slider = input.current!
    const save = () => commit(slider.valueAsNumber)
    slider.addEventListener('change', save)
    return () => slider.removeEventListener('change', save)
  }, [commit])
  return <div className="min-w-0 space-y-1">
    <div className="flex items-center justify-between gap-3 text-sm">
      <label htmlFor={id}>{label}</label>
      <output htmlFor={id} className="text-muted-foreground">{valueText}</output>
    </div>
    <input ref={input} id={id} type="range" min={0} max={max} step={1} value={value} disabled={disabled}
      aria-valuetext={valueText} onChange={event => preview(event.currentTarget.valueAsNumber)}
      className="block h-8 w-full cursor-pointer accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-default disabled:opacity-50" />
  </div>
}

export function BackgroundControl() {
  const { t } = useTranslation()
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const alive = useRef(true)
  const saving = useRef(false)
  const [busy, setBusy] = useState(false)
  const [viewerOpen, setViewerOpen] = useState(false)
  const saved = usePrefs(s => s.customBackground)
  const draft = usePrefs(s => s.backgroundPreview)
  const background = draft === undefined ? saved : draft
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      usePrefs.getState().previewBackground(undefined)
    }
  }, [])

  const apply = async (prepare: () => Promise<CustomBackground | null> | CustomBackground | null) => {
    if (saving.current) return undefined
    saving.current = true
    setBusy(true)
    try {
      const next = await prepare()
      if (!alive.current) return undefined
      usePrefs.getState().previewBackground(next)
      await usePrefs.getState().saveBackground(next)
      if (alive.current && next === null) {
        setViewerOpen(false)
      }
      return next
    } catch (error) {
      usePrefs.getState().previewBackground(undefined)
      const reason = error instanceof Error && ['unsupported', 'tooLarge', 'invalidImage', 'tooLong'].includes(error.message) ? error.message : 'saveFailed'
      toast.error(t(`settings.appearance.backgroundErrors.${reason}`))
      return undefined
    } finally {
      saving.current = false
      if (alive.current) setBusy(false)
    }
  }

  const upload = (file: File) => {
    let created: string | null = null
    const previous = usePrefs.getState().customBackground?.image
    void apply(async () => {
      const prepared = await prepareBackground(file)
      if (prepared.kind === 'static') return { ...DEFAULT_BACKGROUND_OPTIONS, image: prepared.image }
      created = await saveWallpaper(prepared.kind, prepared.blob)
      return { ...DEFAULT_BACKGROUND_OPTIONS, image: created }
    }).then(async saved => {
      if (!saved) {
        if (created) await deleteWallpaper(created)
        return
      }
      if (previous && previous !== saved.image) await deleteWallpaper(previous)
    })
  }

  const rotate = () => {
    if (!background || parseWallpaperRef(background.image)) return
    const rotation = ({ 0: 90, 90: 180, 180: 270, 270: 0 } as const)[background.rotation ?? 0]
    // 先准备好新方向，再落盘；解码或保存失败时，仍可用旧方向。
    const lease = rotation ? acquireTurnedImage(background.image, rotation) : null
    void apply(async () => {
      if (lease) await lease.url
      return { ...background, rotation }
    }).finally(() => lease?.release())
  }

  const remove = () => {
    const current = usePrefs.getState().customBackground?.image
    void apply(() => null).then(next => {
      if (next === null && current) void deleteWallpaper(current)
    })
  }

  const change = (key: Option, value: number, save: boolean) => {
    const state = usePrefs.getState()
    const current = state.backgroundPreview === undefined ? state.customBackground : state.backgroundPreview
    if (!current || saving.current) return
    const next = { ...current, [key]: value }
    if (save) void apply(() => next)
    else state.previewBackground(next)
  }

  return <section className="flex flex-col gap-3" aria-labelledby={`${id}-title`} aria-busy={busy}>
    <div className="space-y-1">
      <h3 id={`${id}-title`} className="text-sm font-medium">{t('settings.appearance.background')}</h3>
      <p id={`${id}-hint`} className="max-w-md text-sm text-muted-foreground">{t('settings.appearance.backgroundHint')}</p>
    </div>
    <input ref={input} type="file" accept={BACKGROUND_FILE_ACCEPT} hidden disabled={busy}
      aria-label={t('settings.appearance.backgroundUpload')} onChange={event => {
        const file = event.currentTarget.files?.[0]
        event.currentTarget.value = ''
        if (file) upload(file)
      }} />
    {background && <WallpaperPreview image={background.image} rotation={background.rotation} busy={busy} onRotate={rotate} viewerOpen={viewerOpen} setViewerOpen={setViewerOpen} />}
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <Button size="sm" variant="outline" disabled={busy} aria-describedby={`${id}-hint ${id}-limits`} onClick={() => input.current?.click()}>
        {t(busy ? 'settings.appearance.backgroundSaving' : background ? 'settings.appearance.backgroundReplace' : 'settings.appearance.backgroundUpload')}
      </Button>
      {background && <Button size="sm" variant="destructive" disabled={busy} onClick={remove}>{t('settings.appearance.backgroundRemove')}</Button>}
      <span id={`${id}-limits`} className="text-xs text-muted-foreground">{t('settings.appearance.backgroundLimits')}</span>
    </div>
    {background && <div className="grid max-w-lg grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
      {(['opacity', 'blur'] as const).map(key => <BackgroundSlider key={key}
        label={t(`settings.appearance.backgroundOptions.${key}`)} value={background[key]} max={key === 'opacity' ? 100 : 20} disabled={busy}
        valueText={key === 'blur' ? t(background.blur ? 'settings.appearance.backgroundBlurAmount' : 'settings.appearance.backgroundBlurOff', { count: background.blur }) : `${background[key]}%`}
        preview={value => change(key, value, false)} commit={value => change(key, value, true)} />)}
    </div>}
  </section>
}

function WallpaperPreview({ image, rotation, busy, onRotate, viewerOpen, setViewerOpen }: {
  image: string
  rotation?: CustomBackground['rotation']
  busy: boolean
  onRotate(): void
  viewerOpen: boolean
  setViewerOpen(open: boolean): void
}) {
  const { t } = useTranslation()
  const media = useWallpaperSource(image, rotation)
  const [natural, setNatural] = useState<{ image: string; url: string; width: number; height: number } | null>(null)
  const reduceMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
  // 新方向解码期间沿用上一帧，让已经打开的弹窗和工具栏保持挂载。
  const shown = natural?.image === image ? natural : null
  const url = media.url ?? shown?.url
  if (!url) return null
  const ready = !!shown && shown.url === media.url
  const rotateLabel = t('settings.appearance.backgroundRotate')
  const view = media.kind === 'video'
    ? <video src={url} muted loop autoPlay={!reduceMotion} playsInline draggable={false} onLoadedMetadata={event => setNatural({ image, url, width: event.currentTarget.videoWidth, height: event.currentTarget.videoHeight })} />
    : <img src={url} alt="" draggable={false} onLoad={event => setNatural({ image, url, width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })} />
  return <div className="flex items-center gap-3">
    <button type="button" className="theme-background-thumbnail" aria-label={t('settings.appearance.backgroundViewImage')}
      disabled={busy || !ready} onClick={() => setViewerOpen(true)}>
      {view}
    </button>
    <p className="text-sm text-muted-foreground">{t('settings.appearance.backgroundThumbnailHint')}</p>
    {shown && <Dialog open={viewerOpen} onOpenChange={setViewerOpen}>
      {viewerOpen && <ZoomViewer title={t('settings.appearance.backgroundViewTitle')} width={shown.width} height={shown.height}
        actions={media.kind === 'static' && <Button type="button" variant="ghost" size="icon-sm" aria-label={rotateLabel} title={rotateLabel} disabled={busy || !ready} onClick={onRotate}>
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M20 5v5h-5M20 10a8 8 0 1 0 .1 4" /></svg>
        </Button>}>
        {media.kind === 'video'
          ? <video src={url} muted loop autoPlay={!reduceMotion} playsInline draggable={false} />
          : <img src={shown.url} alt={t('settings.appearance.backgroundViewTitle')} draggable={false} />}
      </ZoomViewer>}
    </Dialog>}
  </div>
}
