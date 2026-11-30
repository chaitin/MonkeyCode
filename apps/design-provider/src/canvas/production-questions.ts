/**
 * [INPUT]: 读取分镜工程、剧本任务与目标片长估算，依赖协议的确认问题模板。
 * [OUTPUT]: 签发可供用户采用剧本或确认目标片长的原始问题。
 * [POS]: 制作执行端校验签发条件；桌面按同一模板识别可本地化的展示文案。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { productionOutput, productionState, storyboardQuestion, type CanvasDocument, type TextCanvasNode, type ProductionConfirmation } from '@monkeyai/protocol'

const fail = (reason: string): never => { throw new Error(reason) }

/** 只签发分镜文稿的采用与目标片长问题，不再签发媒体生成确认。 */
export function buildProductionConfirmation(root: TextCanvasNode, document: CanvasDocument, kind: 'duration' | 'script_review'): Pick<ProductionConfirmation, 'kind' | 'questions' | 'jobIds'> {
  const production = root.production!
  if (production.kind !== 'storyboard') fail('production_wrong_stage')
  const baseTitle = root.title?.trim() || '当前制作'
  const title = document.nodes.some(node => node.id !== root.id && node.type === 'text' && node.production && node.title === root.title) ? `${baseTitle} · ${root.id}` : baseTitle
  if (kind === 'script_review') {
    const job = production.jobs.find(job => job.kind === 'script')!
    if (job.status !== 'completed' || job.inputContent !== undefined || job.adoptedContent !== undefined || productionOutput(job, document.nodes)?.type !== 'text') fail('production_script_review_not_required')
    return { kind, jobIds: [job.id], questions: [storyboardQuestion(title, { kind })] }
  }
  if (kind !== 'duration') fail('invalid_production_confirmation_kind')
  const estimate = productionState(root, document).timing.recommendation
  if (!estimate.recommendation) fail('production_duration_recommendation_required')
  if (estimate.provisional) fail('production_duration_script_required')
  const recommendation = estimate.recommendation!
  return { kind, questions: [storyboardQuestion(title, { kind, recommendedMs: recommendation.recommendedDurationMs,
    shortTargetMs: estimate.targetTooShort ? production.targetDurationMs : undefined,
  })] }
}
