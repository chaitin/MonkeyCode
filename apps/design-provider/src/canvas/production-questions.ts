import { productionOutput, productionState, type CanvasDocument, type TextCanvasNode, type ProductionConfirmation, type ProductionQuestion } from '@monkeyai/protocol'

const fail = (reason: string): never => { throw new Error(reason) }

/** 只签发分镜文稿的采用与目标片长问题，不再签发媒体生成确认。 */
export function buildProductionConfirmation(root: TextCanvasNode, document: CanvasDocument, kind: 'duration' | 'script_review'): Pick<ProductionConfirmation, 'kind' | 'questions' | 'jobIds'> {
  const production = root.production!
  if (production.kind !== 'storyboard') fail('production_wrong_stage')
  const baseTitle = root.title?.trim() || '当前制作'
  const title = document.nodes.some(node => node.id !== root.id && node.type === 'text' && node.production && node.title === root.title) ? `${baseTitle} · ${root.id}` : baseTitle
  const q = (header: string, question: string, options: ProductionQuestion['options']): ProductionQuestion => ({ header, question: `「${title}」\n${question}`, multiSelect: false, options })
  if (kind === 'script_review') {
    const job = production.jobs.find(job => job.kind === 'script')!
    if (job.status !== 'completed' || job.inputContent !== undefined || job.adoptedContent !== undefined || productionOutput(job, document.nodes)?.type !== 'text') fail('production_script_review_not_required')
    return { kind, jobIds: [job.id], questions: [q('剧本采用', '完整剧本已保存，是否采用这版剧本继续创作视觉设定和分镜？', [{ label: '采用剧本并继续', description: '只继续文稿创作，不授权图片或视频生成。' }, { label: '需要修改', description: '保留剧本，先按你的要求修改。' }, { label: '暂不继续', description: '保留已有文稿，不生成下游内容。' }])] }
  }
  if (kind !== 'duration') fail('invalid_production_confirmation_kind')
  const estimate = productionState(root, document).timing.recommendation
  if (!estimate.recommendation) fail('production_duration_recommendation_required')
  if (estimate.provisional) fail('production_duration_script_required')
  const recommendation = estimate.recommendation!
  return { kind, questions: [q('目标片长', `${estimate.targetTooShort ? `当前${production.targetDurationMs! / 1000}秒放不下完整内容，建议改为` : '按完整剧本估计，建议整片'}${recommendation.recommendedDurationMs / 1000}秒，是否采用？`, [{ label: `${recommendation.recommendedDurationMs / 1000} 秒`, description: '' }, ...(estimate.targetTooShort ? [{ label: `保留 ${production.targetDurationMs! / 1000} 秒，讨论取舍`, description: '不改目标、不自动删改剧情；先说明需要调整的内容。' }] : []), { label: '暂不确认', description: '' }])] }
}
