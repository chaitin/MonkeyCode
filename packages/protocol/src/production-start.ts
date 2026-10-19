import type { CanvasNode } from './design-canvas.ts'
import type { VideoMode } from './models.ts'
import type { CanvasProduction, ProductionJob } from './production.ts'
import { productionFirstFrame } from './production-continuity.ts'
import { productionVideoDecision, productionVideoOrder } from './production-video-review.ts'

export interface ProductionStartChoice { method: 'new_image' | 'previous_tail' | 'text' | 'paused'; mode: VideoMode }

export function productionStartVideo(production: CanvasProduction, nodes: CanvasNode[]) {
  const job = productionVideoOrder(production).find(job => job.status !== 'completed' || productionVideoDecision(production, job, nodes) !== 'accepted')
  return production.stage === 'film' && job?.status === 'pending' && !job.submitted ? job : undefined
}

/** 起始方式只授权输入策略，不授权生成或验收产物。 */
export function productionStartMatches(job: ProductionJob) {
  const choice = job.startChoice, media = job.media
  if (!choice || choice.method === 'paused' || media?.kind !== 'video' || media.mode !== choice.mode) return false
  const first = productionFirstFrame(job)
  if (choice.method === 'text') return media.mode === 'text_to_video' && media.references.length === 0 && ['opening', 'scene_change', 'ellipsis'].includes(job.continuity?.boundary ?? '')
  if (choice.method === 'previous_tail') return Boolean(first?.tailOfJobId && first.tailOfJobId === job.continuity?.previousVideoJobId && !['opening', 'scene_change', 'ellipsis'].includes(job.continuity?.boundary ?? ''))
  return Boolean(first && !first.tailOfJobId)
}
