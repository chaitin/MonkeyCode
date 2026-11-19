/**
 * [INPUT]: 同一轮对话汇总的图片或视频卡片、媒体类型和可访问名称。
 * [OUTPUT]: 单项保留原展示；多项显示主预览和右侧可滚动缩略图，支持点击及方向键切换；首次展示也保存调用 ID，供补早页与重挂后保留选择。
 * [POS]: AssistantMessage 的整轮媒体组，图片和视频分开展示，不按正文或执行步骤拆分。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { Children, cloneElement, isValidElement, useEffect, useRef, useState, type ReactNode } from 'react'
import type { GeneratedImageProps } from './GeneratedImage'
import type { GeneratedVideoProps } from './GeneratedVideo'
import { useGenerationCopy } from './generation-copy'

export function GeneratedImageRow({ label, media = 'image', selectedId, onSelect, children }: { label: string; media?: 'image' | 'video'; selectedId?: string; onSelect?: (id: string) => void; children: ReactNode }) {
  const copy = useGenerationCopy()
  const pictures = Children.toArray(children).filter(isValidElement<GeneratedImageProps | GeneratedVideoProps>)
  const [internalId, setInternalId] = useState<string>()
  const chosen = selectedId ?? internalId
  const active = pictures.find(picture => picture.props.call.id === chosen) ?? pictures[0]
  const activeId = active?.props.call.id
  const choose = (id: string) => {
    if (selectedId === undefined) setInternalId(id)
    onSelect?.(id)
  }
  const thumbnails = useRef<HTMLDivElement>(null)
  useEffect(() => {
    // 默认展示也是选择；临时缺页时的回退不能覆盖已经记住的媒体。
    if (chosen !== undefined || !activeId) return
    setInternalId(activeId)
    onSelect?.(activeId)
  }, [chosen, activeId, onSelect])
  useEffect(() => {
    const rail = thumbnails.current
    const button = rail?.querySelector<HTMLElement>('[aria-pressed="true"]')
    if (!rail || !button) return
    const top = button.offsetTop
    const bottom = top + button.offsetHeight
    if (top < rail.scrollTop) rail.scrollTop = top
    else if (bottom > rail.scrollTop + rail.clientHeight) rail.scrollTop = bottom - rail.clientHeight
  }, [activeId, pictures.length])

  if (pictures.length < 2) return <div className="message-generated-images" data-media={media} role="region" aria-label={label}>{children}</div>
  return <div className="message-generated-images" data-media={media} data-gallery="" role="region" aria-label={label}>
    <div className="message-generated-image-main">{active && cloneElement(active, { variant: 'gallery' })}</div>
    <div className="message-generated-image-rail">
      <div ref={thumbnails} className="message-generated-image-thumbnails" role="group" aria-label={label} onKeyDown={event => {
        if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
        const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('.message-generated-image-thumbnail')]
        const index = buttons.indexOf(event.target as HTMLButtonElement)
        if (index < 0) return
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? pictures.length - 1
          : Math.max(0, Math.min(pictures.length - 1, index + (event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 1)))
        event.preventDefault()
        choose(pictures[next]!.props.call.id)
        buttons[next]?.focus({ preventScroll: true })
      }}>
        {pictures.map((picture, index) => cloneElement(picture, {
          variant: 'thumbnail',
          selected: picture.props.call.id === activeId,
          thumbnailLabel: `${media === 'video' ? copy('videoPreview', 'video.preview') : copy('preview', 'imageGeneration.preview')} ${index + 1}`,
          onSelect: () => choose(picture.props.call.id),
        }))}
      </div>
    </div>
  </div>
}
