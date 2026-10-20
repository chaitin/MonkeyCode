import { useRef, useState } from 'react'
import { productionExecution, productionVideoDecision, productionVideoInput, sameProductionVideoInput, type CanvasDocument, type ProductionJob, type ProductionVideoInput, type TextCanvasNode } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@monkeyai/ui/components/dialog'
import { useDesignCanvas } from '@/entities/design-canvas/store'
import { ProductionVideoReview } from './ProductionVideoReview'

export function ProductionSegmentReviewDialog({ sessionId, designPath, document, root, job, onClose }: { sessionId: string; designPath: string; document: CanvasDocument; root: TextCanvasNode; job: ProductionJob; onClose(): void }) {
  const [frame, setFrame] = useState<{ input: ProductionVideoInput; data_url: string }>()
  const [sending, setSending] = useState(false), [error, setError] = useState('')
  const submitting = useRef(false)
  const input = productionVideoInput(root.production!, job, document.nodes)
  const available = productionExecution(root, document).review_video_job_ids.includes(job.id)
  const ready = available && frame && input && sameProductionVideoInput(frame.input, input)
  const review = async (decision: 'accepted' | 'rejected') => {
    if (!available || !input || decision === 'accepted' && !ready || submitting.current) return
    submitting.current = true; setSending(true); setError('')
    try {
      const saved = await useDesignCanvas.getState().production(sessionId, { root_id: root.id, job_id: job.id, action: decision === 'accepted' ? 'accept_segment' : 'reject_segment', expected_revision: root.production!.revision, review_frame: decision === 'accepted' ? frame : { input } })
      const source = saved.nodes.find((node): node is TextCanvasNode => node.id === root.id && node.type === 'text')
      const accepted = source?.production?.jobs.find(item => item.id === job.id)
      if (!source?.production || !accepted || productionVideoDecision(source.production, accepted, saved.nodes) !== decision || !sameProductionVideoInput(accepted.videoReview!.input, input)) throw new Error('片段确认尚未保存，请重新检查')
      onClose()
    } catch (error) { setError(`确认未保存：${error instanceof Error ? error.message : String(error)}`) }
    finally { submitting.current = false; setSending(false) }
  }
  return <Dialog open onOpenChange={open => { if (!open && !submitting.current) onClose() }}>
    <DialogContent className="max-h-[90vh] overflow-auto sm:max-w-3xl" onPointerDown={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
      <DialogTitle>确认此片段</DialogTitle>
      <DialogDescription>核对实际视频及剪辑尾帧。确认不代表开始下一段。</DialogDescription>
      <ProductionVideoReview key={JSON.stringify(input)} sessionId={sessionId} designPath={designPath} document={document} root={root} job={job} onFrame={setFrame} />
      {!available && <p role="alert">片段状态已变化，请关闭后重新检查。</p>}
      {error && <p role="alert">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button variant="outline" disabled={sending} onClick={onClose}>暂不确认</Button>
        <Button variant="outline" disabled={!available || !input || sending} onClick={() => void review('rejected')}>需要修改</Button>
        <Button disabled={!ready || sending} onClick={() => void review('accepted')}>{sending ? '正在保存…' : '确认此片段'}</Button>
      </div>
    </DialogContent>
  </Dialog>
}
