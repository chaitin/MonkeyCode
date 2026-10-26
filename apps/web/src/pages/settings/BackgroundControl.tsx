/**
 * [INPUT]: 本机背景偏好、图片处理入口与设置文案。
 * [OUTPUT]: 上传、更换、删除背景、可放大的缩略图和界面透明度/模糊调节；静图内嵌保存，动图和视频另存本机并循环播放。说明收成一句，格式和大小跟在按钮旁。
 * [POS]: 外观设置的自定义背景区域，图片仅在本机处理和持久化。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { DEFAULT_BACKGROUND_OPTIONS, type CustomBackground } from '@monkeyai/host-bridge'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog } from '@monkeyai/ui/components/dialog'
import { usePrefs } from '@/shared/prefs/store'
import { BACKGROUND_FILE_ACCEPT, prepareBackground } from '@/shared/theme/background-image'
import { deleteWallpaper, saveWallpaper, useWallpaperSource } from '@/shared/theme/wallpaper-store'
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
  const [natural, setNatural] = useState<{ image: string; width: number; height: number } | null>(null)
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
        setNatural(null)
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
    {background && <WallpaperPreview image={background.image} busy={busy} viewerOpen={viewerOpen} setViewerOpen={setViewerOpen}
      width={natural?.image === background.image ? natural.width : 0} height={natural?.image === background.image ? natural.height : 0}
      onSize={size => setNatural({ image: background.image, ...size })} />}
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

function WallpaperPreview({ image, busy, viewerOpen, setViewerOpen, width, height, onSize }: {
  image: string
  busy: boolean
  viewerOpen: boolean
  setViewerOpen(open: boolean): void
  width: number
  height: number
  onSize(size: { width: number; height: number }): void
}) {
  const { t } = useTranslation()
  const media = useWallpaperSource(image)
  const reduceMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
  if (!media.url) return null
  const ready = width > 0 && height > 0
  const view = media.kind === 'video'
    ? <video src={media.url} muted loop autoPlay={!reduceMotion} playsInline draggable={false} onLoadedMetadata={event => onSize({ width: event.currentTarget.videoWidth, height: event.currentTarget.videoHeight })} />
    : <img src={media.url} alt="" draggable={false} onLoad={event => onSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })} />
  return <div className="flex items-center gap-3">
    <button type="button" className="theme-background-thumbnail" aria-label={t('settings.appearance.backgroundViewImage')}
      disabled={busy || !ready} onClick={() => setViewerOpen(true)}>
      {view}
    </button>
    <p className="text-sm text-muted-foreground">{t('settings.appearance.backgroundThumbnailHint')}</p>
    {ready && <Dialog open={viewerOpen} onOpenChange={setViewerOpen}>
      {viewerOpen && <ZoomViewer title={t('settings.appearance.backgroundViewTitle')} width={width} height={height}>
        {media.kind === 'video'
          ? <video src={media.url} muted loop autoPlay={!reduceMotion} playsInline draggable={false} />
          : <img src={media.url} alt={t('settings.appearance.backgroundViewTitle')} draggable={false} />}
      </ZoomViewer>}
    </Dialog>}
  </div>
}
