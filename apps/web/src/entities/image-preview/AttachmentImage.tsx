import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Image01Icon } from '@hugeicons/core-free-icons'
import { Dialog } from '@monkeyai/ui/components/dialog'
import { ZoomViewer } from '@/shared/ui/ZoomViewer'
import { notifyError } from '@/shared/notify-error'
import { loadImagePreview, type ImageSource, type ImagePreview } from './preview'
import './attachment-image.css'

// 图片附件的两种形态：thumb 是消息流里的小缩略图，进入视口才读取，点击放大；
// chip 是输入框和队列里的文件名，不预读，点击时才读取并直接放大。读不到时保持文件名并提示原因。

type State = { status: 'idle' | 'loading' } | ({ status: 'done' } & ImagePreview)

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

export function AttachmentImage({ source, name, variant = 'thumb', children }: { source: ImageSource; name: string; variant?: 'thumb' | 'chip'; children?: ReactNode }) {
  const { t } = useTranslation()
  const [element, setElement] = useState<HTMLElement | null>(null)
  const visible = useVisible(element, variant === 'thumb')
  const [state, setState] = useState<State>({ status: 'idle' })
  const [open, setOpen] = useState(false)
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null)
  const key = source.kind === 'workspace' ? `${source.sessionId}:${source.path}` : source.uri
  const loaded = useRef('')
  // StrictMode 会先卸载再重新挂载：挂载时必须重新置真，否则第一次读取回来的结果会被丢掉
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const load = (): Promise<ImagePreview> => {
    loaded.current = key
    setState({ status: 'loading' })
    return loadImagePreview(source)
      .catch((): ImagePreview => ({ kind: 'unavailable', reason: 'error' }))
      .then((preview) => {
        if (mounted.current) setState({ status: 'done', ...preview })
        return preview
      })
  }
  useEffect(() => {
    if (variant !== 'thumb' || !visible || loaded.current === key) return
    void load()
    // load 只依赖 source，而 source 的身份由 key 表示
  }, [variant, visible, key])

  const ready = state.status === 'done' && state.kind === 'image'
  const reason = state.status === 'done' && state.kind === 'unavailable' ? state.reason : undefined
  const describe = (why: string) => t(['image.' + why, 'image.unavailable'])
  const measure = (image: HTMLImageElement) => setNatural({ width: image.naturalWidth || 1, height: image.naturalHeight || 1 })
  /** chip 模式：点击时才读取，读到就打开；读不到提示原因 */
  const openChip = async () => {
    const preview = state.status === 'done' ? state : loaded.current === key && state.status === 'loading' ? null : await load()
    if (!preview) return
    if (preview.kind === 'image') setOpen(true)
    else notifyError(new Error(`${name} · ${describe(preview.reason)}`))
  }
  const viewer = ready && (
    <Dialog open={open} onOpenChange={setOpen}>
      {open && <ZoomViewer title={name} width={natural?.width ?? 1} height={natural?.height ?? 1}><img src={state.url} alt={name} draggable={false} onLoad={(event) => { if (!natural) measure(event.currentTarget) }} /></ZoomViewer>}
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
  const label = reason ? describe(reason) : t('image.open')
  return <>
    <button type="button" ref={setElement} className="attachment-image" data-variant="thumb" data-state={ready ? 'ready' : reason ? 'unavailable' : 'loading'}
      title={reason ? `${name} · ${label}` : name} aria-label={`${label}: ${name}`} disabled={!ready} onClick={() => setOpen(true)}>
      {ready
        ? <img src={state.url} alt={name} draggable={false} onLoad={(event) => measure(event.currentTarget)} />
        : <span className="attachment-image-fallback"><HugeiconsIcon icon={Image01Icon} size={14} strokeWidth={1.6} /><span className="attachment-image-name">{name}</span></span>}
    </button>
    {viewer}
  </>
}
