/**
 * [INPUT]: 消息所属会话、图片生成/改图工具调用与工作区限时文件读取。
 * [OUTPUT]: 对话记录内按比例占位的生成面，生成中仅保留点阵，排队、读取和失败提示置于容器内，不展示成功提示或底部描述，支持按实际比例缩放、放大与右下角下载；多图模式提供可选缩略图。
 * [POS]: AssistantMessage 的可见产物，不放入可折叠的执行过程，不打开画布或文件预览。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { useGenerationCopy } from './generation-copy'
import { HugeiconsIcon } from '@hugeicons/react'
import { Download04Icon } from '@hugeicons/core-free-icons'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { ImageGeneration, type ImageGenerationStatus } from '@monkeyai/ui/components/image-generation'
import { Dialog } from '@monkeyai/ui/components/dialog'
import type { ToolCallView } from '@/entities/tool-call/types'
import { fetchToolOutput } from '@/entities/tool-call/output'
import { connect } from '@/services/acp'
import { clientFiles } from '@/services/acp/files'
import { host } from '@/services/host'
import { ZoomViewer } from '@/shared/ui/ZoomViewer'
import { generatedImage, imageGenerationAspect, imageGenerationPrompt, imageGenerationResolution, type GeneratedImageResult } from './generated-image'
import './session-results.css'

type Preview = { key: string; url?: string; failed?: boolean }

function statusOf(call: ToolCallView, image: GeneratedImageResult | undefined, resolved: boolean): ImageGenerationStatus | undefined {
  if (call.status === 'failed') return 'error'
  if (call.status === 'pending') return 'queued'
  if (image) return 'complete'
  if (call.status === 'completed' && resolved) return 'error'
  if (call.status === 'in_progress' || call.status === 'completed') return 'generating'
  return undefined
}

export interface GeneratedImageProps {
  sessionId: string
  call: ToolCallView
  variant?: 'preview' | 'gallery' | 'thumbnail'
  selected?: boolean
  thumbnailLabel?: string
  onSelect?: () => void
}

export function GeneratedImage({ sessionId, call, variant = 'preview', selected, thumbnailLabel, onSelect }: GeneratedImageProps) {
  const copy = useGenerationCopy()
  const [element, setElement] = useState<HTMLElement | null>(null)
  const [visible, setVisible] = useState(typeof IntersectionObserver === 'undefined')
  const [full, setFull] = useState<{ key: string; output: string }>()
  const [preview, setPreview] = useState<Preview>({ key: '' })
  const [attempt, setAttempt] = useState(0)
  const [open, setOpen] = useState(false)
  const [natural, setNatural] = useState<{ key: string; width: number; height: number } | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)
  const key = JSON.stringify([sessionId, call.id, call.status, call.output, call.outputTruncated])
  const output = full?.key === key ? full.output : call.output
  const image = generatedImage(output)
  const resolved = !call.outputTruncated || full?.key === key
  const status = statusOf(call, image, resolved)
  const prompt = imageGenerationPrompt(call.input)
  const current = preview.key === key ? preview : undefined
  const automaticRetry = useRef(false)
  const download = useRef<AbortController | null>(null)
  const path = image?.path
  const dimensions = natural?.key === key ? natural : image
  const aspectRatio = dimensions?.width && dimensions.height
    ? `${dimensions.width} / ${dimensions.height}`
    : imageGenerationAspect(call.input, image) ?? '1 / 1'
  const [aspectWidth, aspectHeight] = aspectRatio.split('/').map(Number)
  const resolution = imageGenerationResolution(image)

  useEffect(() => {
    if (visible || !element || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setVisible(true)
    }, { rootMargin: '200px' })
    observer.observe(element)
    return () => observer.disconnect()
  }, [element, visible])

  useEffect(() => {
    automaticRetry.current = false
    setSaving(false)
    setSaveFailed(false)
    setOpen(false)
    setNatural(null)
    return () => { download.current?.abort() }
  }, [key])

  useEffect(() => {
    if (!visible || !image) return
    let active = true
    setPreview({ key })
    void (async () => {
      if (clientFiles.isRemote()) {
        if (active) setPreview({ key, failed: true })
        return
      }
      const agent = await connect()
      if (!active) return
      const link = await agent.request<{ url: string }>(M.workspaceLink.name, { sessionId, path: image.path })
      if (active) setPreview({ key, url: link.url, failed: !link.url })
    })().catch(() => { if (active) setPreview({ key, failed: true }) })
    return () => { active = false }
  }, [image?.path, key, visible, attempt])

  useEffect(() => {
    if (!visible || image || !call.outputTruncated || full?.key === key) return
    let active = true
    void fetchToolOutput(sessionId, call.id).then(next => {
      if (active) setFull({ key, output: next })
    }).catch(() => { if (active) setFull({ key, output: call.output ?? '' }) })
    return () => { active = false }
  }, [call.id, call.output, call.outputTruncated, full?.key, image, key, sessionId, visible])

  if (!status) return null
  const waitingForUrl = status === 'complete' && !current?.url && !current?.failed
  const displayStatus: ImageGenerationStatus = current?.failed ? 'error' : waitingForUrl ? 'generating' : status
  const statusKey = current?.failed ? 'unavailable' : waitingForUrl ? 'loading' : status
  const showStatus = statusKey !== 'generating' && displayStatus !== 'complete'
  const retry = () => { automaticRetry.current = false; setAttempt(value => value + 1) }
  const save = async () => {
    if (!path || saving) return
    const abort = new AbortController()
    download.current = abort
    setSaving(true)
    setSaveFailed(false)
    try {
      const agent = await connect()
      abort.signal.throwIfAborted()
      const link = await agent.request<{ url: string }>(M.workspaceLink.name, { sessionId, path })
      if (!link.url) throw new Error('image_source_unavailable')
      const response = await fetch(link.url, { signal: abort.signal })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const blob = await response.blob()
      abort.signal.throwIfAborted()
      const name = path.split(/[\\/]/).at(-1) || 'image.png'
      if (host.kind === 'electron') await host.saveFile(new Uint8Array(await blob.arrayBuffer()), name)
      else {
        const objectUrl = URL.createObjectURL(blob)
        try {
          const anchor = document.createElement('a')
          anchor.href = objectUrl
          anchor.download = name
          document.body.append(anchor)
          try { anchor.click() } finally { anchor.remove() }
        } finally { window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000) }
      }
    } catch {
      if (!abort.signal.aborted) setSaveFailed(true)
    } finally {
      if (download.current === abort && !abort.signal.aborted) { download.current = null; setSaving(false) }
    }
  }
  const width = dimensions?.width ?? 1
  const height = dimensions?.height ?? 1
  if (variant === 'thumbnail') return <button
    ref={setElement}
    type="button"
    className="message-generated-image-thumbnail"
    aria-label={thumbnailLabel || copy('preview', 'imageGeneration.preview')}
    aria-pressed={selected}
    aria-busy={displayStatus === 'queued' || displayStatus === 'generating'}
    title={prompt || copy(statusKey, `imageGeneration.${statusKey}`)}
    data-state={displayStatus}
    onClick={() => { if (current?.failed) retry(); onSelect?.() }}
  >
    {current?.url && !current.failed ? <img src={current.url} alt="" draggable={false} onError={() => {
      if (!automaticRetry.current) { automaticRetry.current = true; setAttempt(value => value + 1) }
      else setPreview({ key, failed: true })
    }} /> : <span className="message-generated-image-thumbnail-placeholder" aria-hidden="true">{displayStatus === 'error' ? '!' : '…'}</span>}
  </button>
  return <section ref={setElement} className="message-generated-image" style={{ '--generated-image-aspect': variant === 'gallery' ? 1 : aspectWidth / aspectHeight } as CSSProperties} aria-label={copy('preview', 'imageGeneration.preview')}>
    <ImageGeneration
      status={displayStatus}
      label={prompt || copy('preview', 'imageGeneration.preview')}
      showStatus={false}
      resolution={resolution}
      aspectRatio={variant === 'gallery' ? '1 / 1' : aspectRatio}
      size="fluid"
      mediaClassName="[&_img]:object-contain [&>*]:object-contain"
    >
      {current?.url && !current.failed ? <button type="button" className="message-generated-image-open" aria-label={copy('open', 'image.open')} onClick={() => setOpen(true)}>
        <img src={current.url} alt={prompt || copy('preview', 'imageGeneration.preview')} draggable={false} onLoad={event => {
          const { naturalWidth: width, naturalHeight: height } = event.currentTarget
          if (width > 0 && height > 0) setNatural({ key, width, height })
        }} onError={() => {
          if (!automaticRetry.current) { automaticRetry.current = true; setAttempt(value => value + 1) }
          else setPreview({ key, failed: true })
        }} />
      </button> : null}
    </ImageGeneration>
    {showStatus && <div className={'message-generated-image-status' + (displayStatus === 'error' ? ' is-error' : '')} role={displayStatus === 'error' ? 'alert' : 'status'}>
      <span>{copy(statusKey, `imageGeneration.${statusKey}`)}</span>
      {current?.failed && <button type="button" onClick={retry}>{copy('retry', 'imageGeneration.retry')}</button>}
    </div>}
    {status === 'complete' && path && <div className="message-generated-image-actions">
      <button type="button" className="message-generated-image-download" aria-label={copy(saving ? 'saving' : 'save', saving ? 'imageGeneration.saving' : 'imageGeneration.save')} title={copy(saving ? 'saving' : 'save', saving ? 'imageGeneration.saving' : 'imageGeneration.save')} aria-busy={saving} disabled={saving} onClick={() => void save()}><HugeiconsIcon icon={Download04Icon} size={16} strokeWidth={1.6} aria-hidden="true" /></button>
    </div>}
    {saveFailed && <p className="message-generated-image-error" role="alert">{copy('saveFailed', 'imageGeneration.saveFailed')}</p>}
    <Dialog open={open} onOpenChange={setOpen}>
      {open && current?.url && <ZoomViewer title={prompt || copy('preview', 'imageGeneration.preview')} width={width} height={height}>
        <img src={current.url} alt={prompt || copy('preview', 'imageGeneration.preview')} draggable={false} />
      </ZoomViewer>}
    </Dialog>
  </section>
}
