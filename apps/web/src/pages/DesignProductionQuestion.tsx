/**
 * [INPUT]: 依赖已核定的原生问题、可信保存状态、画布制作记录与回答回调。
 * [OUTPUT]: 修订确认展示独立业务卡片；起始问答的画布已有图片收成列表，其余问题仍使用 QuestionCard。
 * [POS]: 会话页面的跨 feature 组合层，不按问题标题猜测修订归属。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { productionQuestionMatches } from '@monkeyai/protocol'
import { useDesignCanvas } from '@/entities/design-canvas/store'
import { QuestionCard, type QuestionCardProps } from '@/features/sessions/InteractionCards'
import { ProductionRevisionCard } from '@/features/design-canvas/ProductionRevisionCard'
import { renderProductionCanvasImageChoices } from '@/features/design-canvas/ProductionCanvasImageChoices'
import { ProductionQuestionDetails } from '@/features/design-canvas/ProductionQuestionDetails'

export function DesignProductionQuestion({ sessionId, designPath, ...props }: QuestionCardProps & { sessionId: string; designPath: string }) {
  const document = useDesignCanvas(state => state.documents[sessionId])
  const [binding, setBinding] = useState<{ rootId: string; confirmationId: string }>()
  const { ask } = props
  const roots = !ask.loading && !ask.error && ask.questions.length ? document?.nodes.filter(node => {
    const confirmation = node.type === 'text' ? node.production?.confirmation : undefined
    return confirmation?.kind === 'segment_revision' && confirmation.questions.length === ask.questions.length && confirmation.questions.every((question, index) => productionQuestionMatches(question, ask.questions[index]!))
  }) ?? [] : []
  const matched = roots.length === 1 && roots[0]?.type === 'text' ? { rootId: roots[0].id, confirmationId: roots[0].production!.confirmation!.id } : undefined
  // 同一交互一旦核定归属，确认删除或重签只能失效，不能退回普通问答继续答题。
  if (!binding && matched) setBinding(matched)
  const revision = binding ?? matched
  if (revision && !ask.loading && !ask.error) return <ProductionRevisionCard key={revision.confirmationId} sessionId={sessionId} designPath={designPath} {...revision} questions={ask.questions} answerSaved={ask.answerSaved} onSubmit={props.onSubmit} onCancel={props.onSkip} />
  return <QuestionCard {...props} renderOptions={input => renderProductionCanvasImageChoices({ sessionId, designPath, nodes: document?.nodes, ...input })} renderQuestionDetails={onReviewReady => <ProductionQuestionDetails sessionId={sessionId} designPath={designPath} questions={ask.questions} onReviewReady={onReviewReady} />} />
}
