import { useRef, useState } from 'react'
import type { ProductionConfirmation } from '@monkeyai/protocol'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@monkeyai/ui/components/dialog'
import { useDesignCanvas } from '@/entities/design-canvas/store'
import { QuestionCard } from '@/shared/ui/QuestionCard'

export function ProductionVideoSettingsDialog({ sessionId, rootId, confirmation, onConfirmed, onClose }: { sessionId: string; rootId: string; confirmation: ProductionConfirmation; onConfirmed(): void | Promise<void>; onClose(): void }) {
  const submitting = useRef(false)
  const [current, setCurrent] = useState(confirmation)
  const questions = current.questions.map(question => ({ ...question, multiSelect: Boolean(question.multiSelect) }))
  return <Dialog open onOpenChange={open => { if (!open && !submitting.current) onClose() }}>
    <DialogContent className="max-h-[90vh] overflow-auto sm:max-w-xl" onPointerDown={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
      <DialogTitle>视频生成设置</DialogTitle>
      <DialogDescription>先保存当前模型支持的参数，再继续制作；此处不授权付费生成。</DialogDescription>
      <QuestionCard key={current.id} ask={{ requestId: current.id, questions, resolve: () => {} }} onSkip={() => { if (!submitting.current) onClose() }} onSubmit={async answers => {
        if (submitting.current) return
        submitting.current = true
        try {
          await useDesignCanvas.getState().answerProductionQuestion(sessionId, questions, answers, { rootId, confirmationId: current.id })
          const root = useDesignCanvas.getState().documents[sessionId]?.nodes.find(node => node.id === rootId)
          const next = root?.type === 'text' ? root.production?.confirmation : undefined
          if (next?.kind === 'video_settings') { setCurrent(next); return }
          if (root?.type !== 'text' || !root.production?.videoSettings) throw new Error('视频设置尚未保存，请重新读取后确认。')
          await onConfirmed()
        } finally { submitting.current = false }
      }} />
    </DialogContent>
  </Dialog>
}
