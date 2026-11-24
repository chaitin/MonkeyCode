/**
 * [INPUT]: 依赖宿主图片能力和设备目标、可注入的预览缓存、可见性检测与 ZoomViewer。
 * [OUTPUT]: 提供 AttachmentImage 与 absoluteImagePath；缩略图重挂时同步复用已完成预览，不闪回文件名占位；远程文件不提供本机定位。
 * [POS]: 图片预览的渲染入口；缩略图和正文图片进入视口时读取，文件名入口点击时读取。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import { Download04Icon, FolderOpenIcon, Image01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog } from '@monkeyai/ui/components/dialog'
import { ZoomViewer } from '@/shared/ui/ZoomViewer'
import { workspaceAbsolutePath } from '@/shared/workspace-path'
import { host, windowTarget } from '@/services/host'
import { notifyError } from '@/shared/notify-error'
import { cachedImagePreview, loadImagePreview, type ImageSource, type ImagePreview, type ImagePreviewCache } from './preview'
import './attachment-image.css'

// 图片的三种形态：thumb 用于消息流与输入框缩略图，inline 用于回复正文图片，都进入视口才读取、点击放大；
// chip 是队列里的文件名，不预读，点击时才读取并直接放大。读不到时保持文件名并提示原因。
// deferred 用于远程图片：不自动读取，先显示占位，点击才抓取并显示，再点放大。

type State = { status: 'idle' | 'loading' } | ({ status: 'done' } & ImagePreview)

/** 工作区图片的绝对路径：消息里的附件是 file: URI，回复里可能直接写绝对路径；相对路径这里不知道工作目录 */
export function absoluteImagePath(source: ImageSource): string | null {
  if (source.kind !== 'workspace' || source.fileRef) return null
  const path = workspaceAbsolutePath(source.path, '')
  return /^(\/|\\\\|[A-Za-z]:[\\/])/.test(path) ? path : null
}

/** 进入视口一次即为真；没有 IntersectionObserver 的环境（测试）直接算可见 */
function useVisible(element: HTMLElement | null, enabled: boolean): boolean {
  const [visible, setVisible] = useState(typeof IntersectionObserver === 'undefined')
  useEffect(() => {
    if (!enabled || !element || visible || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setVisible(true)
    }, { rootMargin: '200px' })
    observer.observe(element)
    return () => observer.disconnect()
  }, [enabled, element, visible])
  return visible
}

export function AttachmentImage({ source, name, variant = 'thumb', deferred = false, cache, children }: {
  source: ImageSource; name: string; variant?: 'thumb' | 'inline' | 'chip'; deferred?: boolean; cache?: ImagePreviewCache; children?: ReactNode
}) {
  const { t } = useTranslation()
  const [element, setElement] = useState<HTMLElement | null>(null)
  const visible = useVisible(element, variant !== 'chip')
  const [state, setState] = useState<State>(() => {
    const preview = variant === 'thumb' && !deferred ? cachedImagePreview(source, cache) : undefined
    return preview ? { status: 'done', ...preview } : { status: 'idle' }
  })
  const [open, setOpen] = useState(false)
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null)
  const key = source.kind === 'workspace' ? JSON.stringify([source.sessionId, source.path, source.fileRef]) : source.kind === 'host' ? source.uri : source.url
  const request = useMemo(() => ({ key, cache }), [key, cache])
  const loaded = useRef(state.status === 'done' ? request : null)
  // StrictMode 会先卸载再重新挂载：挂载时必须重新置真，否则第一次读取回来的结果会被丢掉
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const load = (): Promise<ImagePreview> => {
    loaded.current = request
    setState({ status: 'loading' })
    return loadImagePreview(source, false, cache)
      .catch((): ImagePreview => ({ kind: 'unavailable', reason: 'error' }))
      .then((preview) => {
        if (mounted.current && loaded.current === request) setState({ status: 'done', ...preview })
        return preview
      })
  }
  useEffect(() => {
    if (variant === 'chip' || deferred || !visible || loaded.current === request) return
    void load()
  }, [variant, deferred, visible, request])

  const current = loaded.current === request
  const ready = current && state.status === 'done' && state.kind === 'image'
  const reason = current && state.status === 'done' && state.kind === 'unavailable' ? state.reason : undefined
  const describe = (why: string) => t(['image.' + why, 'image.unavailable'])
  const measure = (image: HTMLImageElement) => setNatural({ width: image.naturalWidth || 1, height: image.naturalHeight || 1 })
  /** chip 模式：点击时才读取，读到就打开；读不到提示原因 */
  const openChip = async () => {
    const preview = current && state.status === 'done' ? state : current && state.status === 'loading' ? null : await load()
    if (!preview) return
    if (preview.kind === 'image') setOpen(true)
    else notifyError(new Error(`${name} · ${describe(preview.reason)}`))
  }
  const revealPath = absoluteImagePath(source)
  const save = async () => {
    if (!ready) return
    try {
      const result = await host.saveImage(state.url, name)
      if (result.saved) toast.success(result.path ? t('image.saved', { path: result.path }) : t('image.savedPlain'))
    } catch (error) {
      notifyError(error, t('image.saveFailed'))
    }
  }
  const viewer = ready && (
    <Dialog open={open} onOpenChange={setOpen}>
      {open && (
        <ZoomViewer title={name} width={natural?.width ?? 1} height={natural?.height ?? 1} actions={<>
          <Button variant="ghost" size="icon-sm" aria-label={t('image.save')} title={t('image.save')} onClick={() => void save()}><HugeiconsIcon icon={Download04Icon} /></Button>
          {revealPath && windowTarget()?.transport !== 'relay' && <Button variant="ghost" size="icon-sm" aria-label={t('image.reveal')} title={t('image.reveal')} onClick={() => void host.revealInFolder(revealPath).catch((error: unknown) => notifyError(error))}><HugeiconsIcon icon={FolderOpenIcon} /></Button>}
        </>}>
          <img src={state.url} alt={name} draggable={false} onLoad={(event) => { if (!natural) measure(event.currentTarget) }} />
        </ZoomViewer>
      )}
    </Dialog>
  )
  if (variant === 'chip') {
    return <>
      <button type="button" className="attachment-image" data-variant="chip" data-state={state.status === 'loading' ? 'loading' : reason ? 'unavailable' : 'ready'}
        title={reason ? `${name} · ${describe(reason)}` : t('image.open')} aria-label={`${t('image.open')}: ${name}`} onClick={() => void openChip()}>
        {children ?? <><HugeiconsIcon icon={Image01Icon} size={13} strokeWidth={1.6} /><span className="attachment-image-name">{name}</span></>}
      </button>
      {viewer}
    </>
  }
  // 延后读取的占位：还没读过就等点击；读取中和读不到都不可点
  const pending = deferred && (!current || state.status === 'idle')
  const label = reason ? describe(reason) : pending ? t('image.load') : t('image.open')
  return <>
    <button type="button" ref={setElement} className="attachment-image" data-variant={variant} data-state={ready ? 'ready' : reason ? 'unavailable' : pending ? 'pending' : 'loading'}
      title={reason ? `${name} · ${label}` : pending && source.kind === 'remote' ? source.url : name} aria-label={`${label}: ${name}`} disabled={!ready && !pending}
      onClick={() => { if (pending) void load(); else setOpen(true) }}>
      {ready
        ? <img src={state.url} alt={name} draggable={false} onLoad={(event) => measure(event.currentTarget)} />
        : <span className="attachment-image-fallback"><HugeiconsIcon icon={Image01Icon} size={14} strokeWidth={1.6} /><span className="attachment-image-name">{name}</span>{pending && <span className="attachment-image-hint">{t('image.load')}</span>}</span>}
    </button>
    {viewer}
  </>
}
