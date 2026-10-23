import { productionState, type CanvasDocument, type TextCanvasNode } from '@monkeyai/protocol'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@monkeyai/ui/components/dialog'

export function ProductionSourceChanges({ root, document, disabled, onClose, onCreate }: { root: TextCanvasNode; document: CanvasDocument; disabled: boolean; onClose(): void; onCreate?(): void }) {
  const changes = productionState(root, document).sourceUpdates
  const source = document.nodes.find(node => node.id === root.production!.source.nodeId)
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="max-h-[85vh] max-w-4xl overflow-auto">
      <DialogTitle>来源版本差异</DialogTitle>
      <DialogDescription>本方案继续使用创建时的输入快照。来源修改不会覆盖分镜、改变原请求或自动重新生成。采用当前来源会另建独立操作，保留现有方案与素材。</DialogDescription>
      {changes.length ? changes.map(change => <section key={change.node_id} className="grid gap-2 border-b py-3">
        <h3>{document.nodes.find(node => node.id === change.node_id)?.title || change.node_id}</h3>
        <div className="grid gap-4 md:grid-cols-2">
          <div><h4>本次输入快照</h4><pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words text-xs select-text">{change.content}</pre></div>
          <div><h4>当前来源</h4><pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words text-xs select-text">{change.current_content ?? '来源已删除；输入快照仍保留。'}</pre></div>
        </div>
      </section>) : <p>来源与本次输入快照一致。</p>}
      <div className="flex flex-wrap gap-3">
        <button type="button" onClick={onClose}>保留当前方案</button>
        {onCreate && <button type="button" disabled={disabled || source?.type !== 'text' || source.locked} onClick={onCreate}>按当前来源另建分镜方案</button>}
      </div>
    </DialogContent>
  </Dialog>
}
