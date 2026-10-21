import { productionDurationRecommendationState, productionPacingWarnings } from './production-duration.ts'
import type { CanvasNode, TextCanvasNode } from './design-canvas.ts'
import type { CanvasProduction, ProductionJob } from './production.ts'

export interface ProductionTimingBudget {
  events: Array<{ kind: 'dialogue' | 'action' | 'pause' | 'reaction'; startMs: number; endMs: number; description: string; basis: string }>
}
export interface ProductionTimingReview {
  content: string
  durationMs: number
  timing: ProductionTimingBudget
  passed: boolean
  notes: string
}
export interface ProductionTimingIssue {
  code: string
  message: string
  jobId?: string
  expectedMs?: number
  actualMs?: number
}
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const milliseconds = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 86_400_000
export const validProductionDuration = milliseconds

export function validTimingBudget(value: unknown): value is ProductionTimingBudget {
  return record(value) && Object.keys(value).every(key => key === 'events') && Array.isArray(value.events) && value.events.length > 0 && value.events.length <= 100 && value.events.every(event => record(event)
    && Object.keys(event).every(key => ['kind', 'startMs', 'endMs', 'description', 'basis'].includes(key))
    && ['dialogue', 'action', 'pause', 'reaction'].includes(String(event.kind))
    && Number.isSafeInteger(event.startMs) && Number(event.startMs) >= 0 && milliseconds(event.endMs) && event.endMs > Number(event.startMs)
    && typeof event.description === 'string' && Boolean(event.description.trim()) && event.description.length <= 2000
    && typeof event.basis === 'string' && Boolean(event.basis.trim()) && event.basis.length <= 2000)
}
export function validTimingReview(value: unknown): value is ProductionTimingReview {
  return record(value) && Object.keys(value).every(key => ['content', 'durationMs', 'timing', 'passed', 'notes'].includes(key))
    && typeof value.content === 'string' && value.content.length <= 20000 && milliseconds(value.durationMs) && validTimingBudget(value.timing)
    && typeof value.passed === 'boolean' && typeof value.notes === 'string' && Boolean(value.notes.trim()) && value.notes.length <= 2000
}

/** 只读明确的元数据行，不从对白、时间线或生成任务秒数猜镜长。 */
export function storyboardDuration(content: string): number | undefined {
  const lines = content.replace(/\*\*/g, '').split(/\r?\n/).map(line => line.replace(/^\s*[-*+]\s+/, '').trim()).filter(line => /^时长\s*[：:]/.test(line))
  if (lines.length !== 1) return undefined
  const match = /^时长\s*[：:]\s*(\d+(?:\.\d{1,3})?)\s*(?:秒|s)\s*$/i.exec(lines[0]!)
  if (!match) return undefined
  const duration = Math.round(Number(match[1]) * 1000)
  return milliseconds(duration) ? duration : undefined
}

/** 仅补录/规范化已登记的镜长，不改对白动作；歧义或数值冲突必须人工处理。 */
export function normalizeStoryboardDuration(content: string, durationMs: number): string | undefined {
  if (!milliseconds(durationMs)) return undefined
  const lines = content.split(/\r?\n/)
  const indices = lines.flatMap((line, index) => /^\s*(?:[-*+]\s+)?(?:\*\*)?(?:时长|镜头时长|镜长)/.test(line) ? [index] : [])
  const canonical = `时长：${durationMs / 1000} 秒`
  if (!indices.length) return `${canonical}\n${content}`
  if (indices.length !== 1) return undefined
  const index = indices[0]!
  const match = /^\s*(?:[-*+]\s+)?(?:\*\*)?(?:时长|镜头时长|镜长)(?:\*\*)?\s*[：:]?\s*(?:\*\*)?(\d+(?:\.\d{1,3})?)\s*(?:秒|s)(?:\*\*)?\s*(?:[，,；;：:]\s*(.*))?$/i.exec(lines[index]!)
  if (!match || Math.round(Number(match[1]) * 1000) !== durationMs) return undefined
  lines.splice(index, 1, canonical, ...(match[2] ? [match[2]] : []))
  return lines.join('\n')
}

export function productionDurationIssues(production: CanvasProduction): ProductionTimingIssue[] {
  if (production.kind === 'video') return []
  if (!milliseconds(production.targetDurationMs)) return [{ code: 'production_target_duration_required', message: '请先在制作面板确认目标总时长，不能按分镜合计反推目标。' }]
  const shots = production.jobs.filter(job => job.kind === 'storyboard')
  const issues: ProductionTimingIssue[] = shots.filter(job => !milliseconds(job.durationMs)).map(job => ({ code: 'production_shot_duration_required', jobId: job.id, message: `${job.title}（${job.id}）缺少合法的毫秒镜长。` }))
  if (production.sealed && !issues.length) {
    const total = shots.reduce((sum, job) => sum + job.durationMs!, 0)
    if (!shots.length || total !== production.targetDurationMs) issues.push({ code: 'production_total_duration_mismatch', expectedMs: production.targetDurationMs, actualMs: total, message: `目标总时长 ${production.targetDurationMs / 1000} 秒，分镜合计 ${total / 1000} 秒，相差 ${(total - production.targetDurationMs) / 1000} 秒；不能自行改目标或删减内容凑时长。` })
  }
  return issues
}

export function shotTimingIssues(job: ProductionJob, content: string, requireReview = true): ProductionTimingIssue[] {
  const issues: ProductionTimingIssue[] = []
  const add = (code: string, message: string, extra: Partial<ProductionTimingIssue> = {}) => issues.push({ code, jobId: job.id, message: `${job.title}（${job.id}）：${message}`, ...extra })
  const duration = storyboardDuration(content)
  if (duration === undefined) add('production_shot_duration_missing', '正文必须有且只有一行“时长：N 秒”（最多三位小数）。')
  else if (duration !== job.durationMs) add('production_shot_duration_mismatch', `正文写 ${duration / 1000} 秒，任务登记 ${(job.durationMs ?? 0) / 1000} 秒。`, { expectedMs: job.durationMs, actualMs: duration })
  if (!validTimingBudget(job.timing)) add('production_timing_budget_required', '缺少完整动作、对白、停顿和反应的估时时间线及依据。')
  else {
    const end = Math.max(...job.timing.events.map(event => event.endMs))
    if (end > (job.durationMs ?? 0)) add('production_shot_overloaded', `内容估计至少需要 ${end / 1000} 秒，超过镜长 ${(job.durationMs ?? 0) / 1000} 秒。`, { expectedMs: job.durationMs, actualMs: end })
    else if (validProductionDuration(job.durationMs)) {
      // 按区间并集找空档，避免并行对白与动作重复计时掩盖空白。
      let cursor = 0
      const gaps: Array<[number, number]> = []
      for (const event of [...job.timing.events].sort((a, b) => a.startMs - b.startMs)) {
        if (event.startMs > cursor) gaps.push([cursor, event.startMs])
        cursor = Math.max(cursor, event.endMs)
      }
      if (cursor < job.durationMs) gaps.push([cursor, job.durationMs])
      if (gaps.length) add('production_shot_unbudgeted_time', `${gaps.map(([start, finish]) => `${start}–${finish}ms`).join('、')} 未分配表演内容；起势、完整动作/对白、必要反应和交接须有具体事件及依据，不能只加长秒数或静止填充。`, { expectedMs: job.durationMs, actualMs: job.durationMs - gaps.reduce((sum, [start, finish]) => sum + finish - start, 0) })
    }
  }
  if (requireReview) {
    const review = job.timingReview
    if (!review || review.content !== content || review.durationMs !== job.durationMs || JSON.stringify(review.timing) !== JSON.stringify(job.timing)) add('production_timing_review_required', '当前正文和时间预算尚未完成第二遍复核，修改后需重新复核。')
    else if (!review.passed) add('production_timing_review_failed', `时间预算复核未通过：${review.notes}`)
  }
  return issues
}

export function productionTimingState(production: CanvasProduction, nodes: CanvasNode[], root?: TextCanvasNode) {
  const issues = productionDurationIssues(production)
  const recommendation = productionDurationRecommendationState(production, nodes, root)
  if (production.durationRecommendation && !recommendation.recommendation) issues.push({ code: 'production_duration_recommendation_stale', message: '内容估时已因文稿或来源变化失效，请按完整当前内容重新推荐，不能沿用旧片长建议。' })
  const shots = production.jobs.filter(job => job.kind === 'storyboard')
  // 原剧本推荐不锁死用户剪短后的版本；每镜当前正文与完整表演预算必须已独立复核。
  const reviewedCut = shots.length > 0 && shots.every(job => {
    const node = nodes.find(node => node.id === job.nodeId)
    return job.status === 'completed' && node?.type === 'text' && Boolean(node.content.trim()) && !shotTimingIssues(job, node.content).length
  })
  if (recommendation.targetTooShort && !reviewedCut) issues.push({ code: 'production_content_duration_overloaded', expectedMs: production.targetDurationMs, actualMs: recommendation.contentDurationMs, message: `当前完整内容估计需要${recommendation.contentDurationMs! / 1000}秒，目标仅${production.targetDurationMs! / 1000}秒；推荐${recommendation.recommendation!.recommendedDurationMs / 1000}秒。延长须由用户确认，保留短片长则先明确内容取舍，不能切碎分镜、删词或加速硬塞。` })
  for (const job of production.jobs.filter(job => job.kind === 'storyboard' && job.status === 'completed')) {
    const node = nodes.find(node => node.id === job.nodeId)
    const content = job.inputContent ?? (node?.type === 'text' ? node.content : undefined)
    if (content !== undefined) issues.push(...shotTimingIssues(job, content))
  }
  return { recommendation, pacingWarnings: productionPacingWarnings(production), targetDurationMs: production.targetDurationMs, shotsDurationMs: production.jobs.filter(job => job.kind === 'storyboard').reduce((sum, job) => sum + (job.durationMs ?? 0), 0), issues }
}
