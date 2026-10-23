import { useLayoutEffect } from 'react'
import { productionDurationRecommendationState, productionQuestionMatches, type ProductionQuestion } from '@monkeyai/protocol'
import { useDesignCanvas } from '@/entities/design-canvas/store'

/** 仅展示分镜剧本采用与目标片长详情；历史生成问答不能恢复为新生成入口。 */
export function ProductionQuestionDetails({ sessionId, questions, onReviewReady }: { sessionId: string; onReviewReady?(ready: boolean): void; questions: Array<{ header: string; question: string; multiSelect?: boolean; options: Array<{ label: string; description?: string }> }> }) {
  const document = useDesignCanvas(state => state.documents[sessionId])
  const roots = document?.nodes.filter(node => node.type === 'text' && node.production?.confirmation?.questions.length === questions.length && node.production.confirmation.questions.every((expected: ProductionQuestion) => questions.some(actual => productionQuestionMatches(expected, actual)))) ?? []
  const root = roots.length === 1 && roots[0]?.type === 'text' ? roots[0] : undefined
  const pending = root?.production?.confirmation
  const script = pending?.kind === 'script_review' ? document?.nodes.find(node => node.id === root?.production?.jobs.find(job => pending.jobIds?.includes(job.id))?.nodeId) : undefined
  const retired = Boolean(pending && (root?.production?.kind !== 'storyboard' || !['duration', 'script_review'].includes(pending.kind)))
  useLayoutEffect(() => {
    onReviewReady?.(!retired && (pending?.kind === 'script_review' ? script?.type === 'text' && Boolean(script.content.trim()) : !questions.some(question => question.header === '剧本采用') || Boolean(pending)))
  }, [retired, pending?.id, pending?.kind, script, questions, onReviewReady])
  if (retired) return <p role="alert">旧媒体编排确认已停用，请取消。原任务只能查询，不会重新生成。</p>
  if (!document || !pending || !root) return questions.some(question => question.header === '剧本采用') ? <p role="alert">剧本确认已失效或尚未同步，请重新读取分镜记录。</p> : null
  if (pending.kind === 'script_review') return script?.type === 'text' ? <details open><summary>{script.title || '待采用剧本'}</summary><pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words text-sm select-text">{script.content}</pre></details> : <p role="alert">剧本尚未同步，不能采用。</p>
  const estimate = productionDurationRecommendationState(root.production!, document.nodes, root)
  const recommendation = estimate.recommendation
  if (!recommendation) return <p role="alert">当前文稿尚无有效的内容估时，请重新评估后再确认片长。</p>
  return <section className="grid gap-2 text-sm" data-production-duration-recommendation>
    <p className="text-xs">按文稿估计，非实际视频时长。</p>
    <details className="select-text"><summary className="cursor-pointer">查看估时依据</summary>{estimate.targetTooShort && <p role="alert">当前目标不足以容纳完整内容，需延长片长或调整内容。</p>}<p>{estimate.provisional ? '来源暂估 · ' : ''}推荐整片 {recommendation.recommendedDurationMs / 1000} 秒 · 内容估时 {estimate.contentDurationMs! / 1000} 秒</p><p>{recommendation.notes}</p><p className="text-xs">估时来自当前文稿，不是实测；真实并行动作可重叠，不把字数或分镜合计当作表演时长。</p><ol className="grid gap-2">{recommendation.timing.events.map((event, index) => <li key={index}>{event.startMs / 1000}–{event.endMs / 1000} 秒：{event.description}<p className="text-xs">依据：{event.basis}</p></li>)}</ol></details>
  </section>
}
