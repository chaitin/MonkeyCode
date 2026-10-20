/**
 * [INPUT]: 依赖精确绑定的制作确认、真实首尾预览、可信保存状态及会话回答回调。
 * [OUTPUT]: 独立修订方案卡片；未保存重试仍校验方案与预览，已保存仅重发原回答回执。
 * [POS]: 视频修订业务界面，与普通 QuestionCard 分离，不自行授权生成。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useRef, useState } from 'react'
import { productionQuestionMatches } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { useDesignCanvas } from '@/entities/design-canvas/store'
import type { Answer, Question } from '@/services/acp'
import { ProductionRevisionDetails } from './ProductionRevisionDetails'

export function ProductionRevisionCard({ sessionId, designPath, rootId, confirmationId, questions, answerSaved = false, onSubmit, onCancel }: {
  sessionId: string; designPath: string; rootId: string; confirmationId: string; questions: Question[]
  answerSaved?: boolean
  onSubmit(answers: Answer[]): void | Promise<void>; onCancel(): void
}) {
  const document = useDesignCanvas(state => state.documents[sessionId])
  const root = document?.nodes.find(node => node.id === rootId)
  const confirmation = root?.type === 'text' ? root.production?.confirmation : undefined
  const valid = confirmation?.id === confirmationId && confirmation.kind === 'segment_revision' && Boolean(confirmation.revisionPlan) && questions.length === 1 && confirmation.questions.length === questions.length && confirmation.questions.every((question, index) => productionQuestionMatches(question, questions[index]!))
  const [ready, setReady] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [invalidated, setInvalidated] = useState(false)
  const [retryAnswers, setRetryAnswers] = useState<Answer[]>()
  const submittingRef = useRef(false)
  const disabled = !valid || invalidated || submitting || answerSaved || Boolean(retryAnswers)
  const canSave = (answers: Answer[]) => answerSaved || valid && (!answers.some(answer => answer.selected.includes(questions[0]!.options[0]!.label)) || ready)
  const save = async (answers: Answer[]) => {
    if (submittingRef.current || invalidated || !canSave(answers)) return
    submittingRef.current = true; setSubmitting(true); setSaveError('')
    try {
      await onSubmit(answers)
      setRetryAnswers(undefined)
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error))
      setInvalidated(error instanceof Error && 'code' in error && error.code === 'production_confirmation_changed')
      setRetryAnswers(answers)
    } finally { submittingRef.current = false; setSubmitting(false) }
  }
  const submit = (label: string, approving: boolean) => {
    if (disabled || approving && !ready) return
    void save(questions.map(question => ({ header: question.header, question: question.question, selected: [label] })))
  }
  return <section className="mr-12 flex min-w-0 flex-col gap-4 rounded-[14px] border border-border bg-background p-4" data-interaction="production-revision" aria-label="视频修订方案" aria-busy={submitting}>
    <p className="m-0 text-xs text-muted-foreground">片段修订 · 仅确认方案，不生成素材</p>
    {valid && document && root?.type === 'text' ? <ProductionRevisionDetails sessionId={sessionId} designPath={designPath} document={document} root={root} confirmation={confirmation} onReady={setReady} /> : !submitting && !answerSaved && <p role="alert" className="text-sm text-destructive">当前修订方案已失效或尚未同步，请取消后重新读取制作记录；不会创建版本或生成素材。</p>}
    {valid && <details className="text-xs text-muted-foreground"><summary className="cursor-pointer">查看完整确认说明</summary>{questions.map(question => <div key={question.header}><p className="whitespace-pre-wrap break-words">{question.question}</p><ul className="mt-2 grid gap-1">{question.options.map(option => <li key={option.label}>{option.label}：{option.description}</li>)}</ul></div>)}</details>}
    {saveError && <p role="alert" className="text-sm text-destructive">{saveError}</p>}
    <div className="flex flex-wrap items-center gap-2 border-t border-border/70 pt-3">
      <Button size="sm" variant="ghost" className="mr-auto" disabled={submitting || answerSaved} onClick={onCancel}>取消</Button>
      {retryAnswers && !invalidated ? <Button size="sm" disabled={submitting || !canSave(retryAnswers)} onClick={() => void save(retryAnswers)}>{submitting && <Spinner className="size-3" />}重试提交</Button> : questions[0]?.options.map((option, index) => <Button key={option.label} size="sm" className={index === 0 ? 'order-last' : undefined} variant={index === 0 ? 'default' : 'outline'} disabled={disabled || index === 0 && !ready} title={option.description} onClick={() => submit(option.label, index === 0)}>{submitting && index === 0 && <Spinner className="size-3" />}{option.label}</Button>)}
    </div>
  </section>
}
