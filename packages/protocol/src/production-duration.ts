import type { CanvasNode, TextCanvasNode } from './design-canvas.ts'
import type { CanvasProduction } from './production.ts'
import { validProductionDuration, validTimingBudget, type ProductionTimingBudget } from './production-timing.ts'

/** 独立于用户目标的内容估时，绑定实际文稿；不是字数除语速，也不是分镜合计。 */
export interface ProductionDurationRecommendation {
  sourceNodeId: string
  sourceContent: string
  timing: ProductionTimingBudget
  recommendedDurationMs: number
  notes: string
}
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
export const productionContentDuration = (timing: ProductionTimingBudget) => Math.max(...timing.events.map(event => event.endMs))
export function validDurationRecommendation(value: unknown): value is ProductionDurationRecommendation {
  return record(value) && Object.keys(value).every(key => ['sourceNodeId', 'sourceContent', 'timing', 'recommendedDurationMs', 'notes'].includes(key))
    && typeof value.sourceNodeId === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value.sourceNodeId)
    && typeof value.sourceContent === 'string' && Boolean(value.sourceContent.trim()) && value.sourceContent.length <= 20000
    && validTimingBudget(value.timing) && validProductionDuration(value.recommendedDurationMs) && value.recommendedDurationMs >= productionContentDuration(value.timing)
    && typeof value.notes === 'string' && Boolean(value.notes.trim()) && value.notes.length <= 2000
}
export function productionDurationSource(production: CanvasProduction, nodes: CanvasNode[], root?: TextCanvasNode): TextCanvasNode | undefined {
  const script = production.jobs.find(job => job.kind === 'script' && job.status === 'completed')
  const node = nodes.find(node => node.id === script?.nodeId)
  if (node?.type === 'text' && (script?.inputContent ?? script?.adoptedContent ?? node.content).trim()) return { ...node, content: script?.inputContent ?? script?.adoptedContent ?? node.content }
  return root ?? nodes.find((node): node is TextCanvasNode => node.id === production.durationRecommendation?.sourceNodeId && node.type === 'text')
}
/** 只同步唯一、独立的目标片长元数据行，不改对白、动作、段落预算或歧义行。 */
export function normalizeScriptTargetDuration(content: string, targetDurationMs: number | undefined): string {
  if (!validProductionDuration(targetDurationMs)) return content
  const metadata = /^[\t ]*(?:[-*+][\t ]+)?(?:\*\*)?目标(?:时长|片长)(?:\*\*)?[\t ]*[：:][\t ]*(?:\*\*)?\d+(?:\.\d{1,3})?[\t ]*(?:秒|s)(?:\*\*)?[\t ]*\r?$/gim
  if ([...content.matchAll(metadata)].length !== 1) return content
  return content.replace(metadata, `目标时长：${targetDurationMs / 1000} 秒`)
}
export function productionDurationRecommendationState(production: CanvasProduction, nodes: CanvasNode[], root?: TextCanvasNode) {
  const source = productionDurationSource(production, nodes, root)
  const saved = production.durationRecommendation
  const current = saved && source?.id === saved.sourceNodeId && normalizeScriptTargetDuration(source.content, production.targetDurationMs) === normalizeScriptTargetDuration(saved.sourceContent, production.targetDurationMs) ? saved : undefined
  // 推荐绑定本操作的来源快照；视频子集不继承整稿片长门槛。
  const required = production.kind !== 'video' && (production.targetDurationMs === undefined || saved !== undefined) && !current
  const contentDurationMs = current ? productionContentDuration(current.timing) : undefined
  return {
    required, sourceNodeId: source?.id,
    recommendation: current ? { sourceNodeId: current.sourceNodeId, timing: current.timing, recommendedDurationMs: current.recommendedDurationMs, notes: current.notes } : undefined,
    contentDurationMs,
    provisional: !production.jobs.some(job => job.kind === 'script' && job.status === 'completed' && job.nodeId === source?.id),
    targetTooShort: production.targetDurationMs !== undefined && contentDurationMs !== undefined && production.targetDurationMs < contentDurationMs,
    belowRecommended: production.targetDurationMs !== undefined && current !== undefined && production.targetDurationMs < current.recommendedDurationMs,
  }
}

/** 节奏风险提示而非镜长硬下限；快剪/蒙太奇可以合理使用短镜，不能为了报警机械拉长。 */
export function productionPacingWarnings(production: CanvasProduction) {
  const shots = production.jobs.filter(job => job.kind === 'storyboard').sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  const warnings: Array<{ code: string; jobIds: string[]; message: string }> = []
  let run: typeof shots = []
  const flush = () => {
    if (run.length >= 3) warnings.push({ code: 'production_fragmented_pacing', jobIds: run.map(job => job.id), message: `连续${run.length}镜均短于3秒（${run.map(job => `${job.title} ${job.durationMs! / 1000}秒`).join('、')}），可能把同一动作拆碎。请检查是否为有意快剪；优先合并同机位连续动作，不靠增加切镜容纳超载内容。3秒仅为提示阈值，不是镜长下限。` })
    run = []
  }
  for (const shot of shots) {
    if (shot.durationMs !== undefined && shot.durationMs < 3000) run.push(shot)
    else flush()
  }
  flush()
  return warnings
}
