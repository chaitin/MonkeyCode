/**
 * [INPUT]: 已核定的原生问题、画布确认记录、窗口词表与回答回调。
 * [OUTPUT]: 投影可识别的剧本和片长问答；沿原问题及选项值提交用户选择。
 * [POS]: 会话页面组合层，不再启动旧媒体修订、首尾帧或授权界面。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { useDesignCanvas } from '@/entities/design-canvas/store'
import { storyboardQuestionDisplay } from '@/features/design-canvas/production-question-view'
import { QuestionCard, type QuestionCardProps } from '@/features/sessions/InteractionCards'
import { ProductionQuestionDetails } from '@/features/design-canvas/ProductionQuestionDetails'

export function DesignProductionQuestion({ sessionId, designPath: _designPath, ...props }: QuestionCardProps & { sessionId: string; designPath: string }) {
  const { t } = useTranslation()
  const document = useDesignCanvas(state => state.documents[sessionId])
  return <QuestionCard {...props} presentQuestion={props.ask.questions.length === 1 ? question => storyboardQuestionDisplay(document, question, t) : undefined} renderQuestionDetails={onReviewReady => <ProductionQuestionDetails sessionId={sessionId} questions={props.ask.questions} onReviewReady={onReviewReady} />} />
}
