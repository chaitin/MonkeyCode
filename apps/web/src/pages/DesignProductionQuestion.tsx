/**
 * [INPUT]: 已核定的原生问题、可信保存状态与回答回调。
 * [OUTPUT]: 通用 QuestionCard，仅为分镜剧本采用和目标片长附加详情。
 * [POS]: 会话页面组合层，不再启动旧媒体修订、首尾帧或授权界面。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { QuestionCard, type QuestionCardProps } from '@/features/sessions/InteractionCards'
import { ProductionQuestionDetails } from '@/features/design-canvas/ProductionQuestionDetails'

export function DesignProductionQuestion({ sessionId, designPath: _designPath, ...props }: QuestionCardProps & { sessionId: string; designPath: string }) {
  return <QuestionCard {...props} renderQuestionDetails={onReviewReady => <ProductionQuestionDetails sessionId={sessionId} questions={props.ask.questions} onReviewReady={onReviewReady} />} />
}
