/**
 * [INPUT]: 依赖 markstream 图表、diagram-viewport 快照与共享 ZoomViewer。
 * [OUTPUT]: 导出 MermaidBlock，提供图表及可缩放的完整快照。
 * [POS]: Markdown 的 Mermaid 适配器；放大查看复用图片查看器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useId, useState, type ComponentProps } from 'react'
import { MermaidBlockNode } from 'markstream-react'
import { useTranslation } from 'react-i18next'
import { Dialog } from '@monkeyai/ui/components/dialog'
import { ZoomViewer } from '../ui/ZoomViewer'
import { snapshotDiagram, type DiagramSnapshot } from './diagram-viewport'
import './mermaid.css'

export function MermaidBlock(props: ComponentProps<typeof MermaidBlockNode>) {
  const { t } = useTranslation()
  const prefix = useId().replace(/[^\w-]/g, '')
  const [diagram, setDiagram] = useState<DiagramSnapshot | null>(null)
  return <>
    <MermaidBlockNode {...props} onOpenModal={event => {
      props.onOpenModal?.(event)
      if (event.defaultPrevented || !event.svgElement) return
      event.preventDefault()
      setDiagram(snapshotDiagram(event.svgElement, prefix))
    }} />
    <Dialog open={diagram !== null} onOpenChange={open => { if (!open) setDiagram(null) }}>
      {diagram && <ZoomViewer title={t('diagram.title')} width={diagram.width} height={diagram.height} hint={t('diagram.hint')}><div dangerouslySetInnerHTML={{ __html: diagram.svg }} /></ZoomViewer>}
    </Dialog>
  </>
}
