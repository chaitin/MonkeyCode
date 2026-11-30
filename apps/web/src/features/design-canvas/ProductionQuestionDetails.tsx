/**
 * [INPUT]: 读取当前窗口词表、画布制作记录与待确认问题，按协议匹配同一组问题。
 * [OUTPUT]: 按窗口语言展示估时区间与审核状态，保留剧本、事件及依据原文，通知问答面板是否可确认。
 * [POS]: 制作问答的只读详情。过期确认和已停用的历史操作不能重新执行。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useLayoutEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { productionDurationRecommendationState } from '@monkeyai/protocol'
import { productionQuestionRoot } from './production-question-view'
import { useDesignCanvas } from '@/entities/design-canvas/store'

/** 仅展示分镜剧本采用与目标片长详情；历史生成问答不能恢复为新生成入口。 */
export function ProductionQuestionDetails({ sessionId, questions, onReviewReady }: { sessionId: string; onReviewReady?(ready: boolean): void; questions: Array<{ header: string; question: string; multiSelect?: boolean; options: Array<{ label: string; description?: string }> }> }) {
  const { t } = useTranslation()
  const document = useDesignCanvas(state => state.documents[sessionId])
  const root = productionQuestionRoot(document, questions)
  const pending = root?.production?.confirmation
  const script = pending?.kind === 'script_review' ? document?.nodes.find(node => node.id === root?.production?.jobs.find(job => pending.jobIds?.includes(job.id))?.nodeId) : undefined
  const retired = Boolean(pending && (root?.production?.kind !== 'storyboard' || !['duration', 'script_review'].includes(pending.kind)))
  useLayoutEffect(() => {
    onReviewReady?.(!retired && (pending?.kind === 'script_review' ? script?.type === 'text' && Boolean(script.content.trim()) : !questions.some(question => question.header === '剧本采用') || Boolean(pending)))
  }, [retired, pending?.id, pending?.kind, script, questions, onReviewReady])
  const review = 'whiteboard.review.'
  if (retired) return <p role="alert">{t(review + 'retired')}</p>
  if (!document || !pending || !root) return questions.some(question => question.header === '剧本采用') ? <p role="alert">{t(review + 'stale')}</p> : null
  if (pending.kind === 'script_review') return script?.type === 'text' ? <details open><summary dir="auto">{script.title || t(review + 'script')}</summary><pre dir="auto" className="max-h-96 overflow-auto whitespace-pre-wrap break-words text-sm select-text">{script.content}</pre></details> : <p role="alert">{t(review + 'missingScript')}</p>
  const estimate = productionDurationRecommendationState(root.production!, document.nodes, root)
  const recommendation = estimate.recommendation
  if (!recommendation) return <p role="alert">{t(review + 'missingEstimate')}</p>
  return <section className="grid gap-2 text-sm" data-production-duration-recommendation>
    <p className="text-xs">{t(review + 'estimated')}</p>
    <details className="select-text">
      <summary className="cursor-pointer">{t(review + 'details')}</summary>
      {estimate.targetTooShort && <p role="alert">{t(review + 'tooShort')}</p>}
      <p>{estimate.provisional && <>{t(review + 'provisional')} · </>}{t(review + 'summary', {
        recommended: recommendation.recommendedDurationMs / 1000, content: estimate.contentDurationMs! / 1000,
      })}</p>
      <p dir="auto">{recommendation.notes}</p>
      <p className="text-xs">{t(review + 'method')}</p>
      <ol className="grid gap-2">{recommendation.timing.events.map((event, index) => <li key={index}>
        {t(review + 'timeRange', { start: event.startMs / 1000, end: event.endMs / 1000 })}<bdi>{event.description}</bdi>
        <p className="text-xs">{t(review + 'basis')}<bdi>{event.basis}</bdi></p>
      </li>)}</ol>
    </details>
  </section>
}
