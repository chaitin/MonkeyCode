/**
 * [INPUT]: 同一轮对话汇总的图片卡片和可访问名称。
 * [OUTPUT]: 单图保留原展示；多图显示主图和右侧可滚动缩略图，支持点击及方向键切换；首次展示也保存图片 ID，供调用方在补早页与重挂后保留选择。
 * [POS]: AssistantMessage 的整轮图片组，不识别工具结果，不按正文或执行步骤拆分。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { Children, cloneElement, isValidElement, useEffect, useRef, useState, type ReactNode } from 'react'
import type { GeneratedImageProps } from './GeneratedImage'
import { useGenerationCopy } from './generation-copy'

export function GeneratedImageRow({ label, selectedId, onSelect, children }: { label: string; selectedId?: string; onSelect?: (imageId: string) => void; children: ReactNode }) {
  const copy = useGenerationCopy()
  const pictures = Children.toArray(children).filter(isValidElement<GeneratedImageProps>)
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
    // 默认展示也是选择；临时缺页时的回退不能覆盖已经记住的图片。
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

  if (pictures.length < 2) return <div className="message-generated-images" role="region" aria-label={label}>{children}</div>
  return <div className="message-generated-images" data-gallery="" role="region" aria-label={label}>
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
          thumbnailLabel: `${copy('preview', 'imageGeneration.preview')} ${index + 1}`,
          onSelect: () => choose(picture.props.call.id),
        }))}
      </div>
    </div>
  </div>
}
