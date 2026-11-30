/**
 * [INPUT]: 读取制作方案使用的来源快照、画布中的当前文稿及桌面词表。
 * [OUTPUT]: 展示原文差异，并提供保留当前方案或按当前来源另建方案的入口。
 * [POS]: 文稿工具栏的只读对照窗口。创建入口由调用方授权，切换语言保留两版正文。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { productionState, type CanvasDocument, type TextCanvasNode } from '@monkeyai/protocol'
import { useTranslation } from 'react-i18next'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@monkeyai/ui/components/dialog'

export function ProductionSourceChanges({ root, document, disabled, onClose, onCreate }: { root: TextCanvasNode; document: CanvasDocument; disabled: boolean; onClose(): void; onCreate?(): void }) {
  const changes = productionState(root, document).sourceUpdates
  const { t } = useTranslation()
  const source = document.nodes.find(node => node.id === root.production!.source.nodeId)
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="max-h-[85vh] max-w-4xl overflow-auto" closeLabel={t('common.close')}>
      <DialogTitle>{t('whiteboard.compareTitle')}</DialogTitle>
      <DialogDescription>{t('whiteboard.compareDescription')}</DialogDescription>
      {changes.length ? changes.map(change => <section key={change.node_id} className="grid gap-2 border-b py-3">
        <h3><bdi>{document.nodes.find(node => node.id === change.node_id)?.title || change.node_id}</bdi></h3>
        <div className="grid gap-4 md:grid-cols-2">
          <div><h4>{t('whiteboard.snapshot')}</h4><pre dir="auto" className="max-h-64 overflow-auto whitespace-pre-wrap break-words text-xs select-text">{change.content}</pre></div>
          <div><h4>{t('whiteboard.current')}</h4><pre dir="auto" className="max-h-64 overflow-auto whitespace-pre-wrap break-words text-xs select-text">{change.current_content ?? t('whiteboard.removed')}</pre></div>
        </div>
      </section>) : <p>{t('whiteboard.identical')}</p>}
      <div className="flex flex-wrap gap-3">
        <button type="button" onClick={onClose}>{t('whiteboard.keepPlan')}</button>
        {onCreate && <button type="button" disabled={disabled || source?.type !== 'text' || source.locked} onClick={onCreate}>{t('whiteboard.newPlan')}</button>}
      </div>
    </DialogContent>
  </Dialog>
}
