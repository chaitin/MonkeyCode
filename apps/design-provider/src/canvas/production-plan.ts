import type { CanvasProduction } from '@monkeyai/protocol'

export interface ProductionPlanIssue { code: string; field: string; detail: string; jobId?: string; missing_ids?: string[] }

/** 分镜清单的结构校验；不再规划、修复或授权历史视频生成。 */
export function productionPlanIssues(production: CanvasProduction): ProductionPlanIssue[] {
  const issues: ProductionPlanIssue[] = []
  const add = (code: string, field: string, detail: string, jobId?: string) => issues.push({ code, field, detail, ...(jobId ? { jobId } : {}) })
  const shots = production.jobs.filter(job => job.kind === 'storyboard').sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  if (production.jobs.filter(job => job.kind === 'script').length !== 1) add('production_plan_incomplete', 'jobs.script', '制作记录必须恰好有一个剧本任务。')
  if (shots.length > 200) add('production_too_many_shots', 'jobs.storyboard', '分镜不能超过200个。')
  if (shots.some((shot, index) => shot.order !== index + 1)) add('production_invalid_shot_order', 'jobs.storyboard.order', '分镜order必须从1连续编号。')
  for (const kind of ['assets', 'storyboard'] as const) if (!production.jobs.some(job => job.kind === kind)) add('production_plan_incomplete', `jobs.${kind}`, `缺少${kind === 'assets' ? '视觉设定' : '分镜'}任务。`)
  for (const shot of shots) if (!shot.durationMs) add('production_plan_incomplete', 'durationMs', '分镜缺少时长。', shot.id)
  return issues
}
