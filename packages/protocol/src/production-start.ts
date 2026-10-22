import type { CanvasNode } from './design-canvas.ts'
import type { VideoMode } from './models.ts'
import type { CanvasProduction, ProductionJob } from './production.ts'
import { productionFirstFrame } from './production-continuity.ts'
import { productionVideoDecision, productionVideoOrder } from './production-video-review.ts'

export interface ProductionStartChoice { method: 'new_image' | 'previous_tail' | 'text' | 'paused'; mode: VideoMode }

export function productionStartVideo(production: CanvasProduction, nodes: CanvasNode[]) {
  const videos = productionVideoOrder(production)
  const job = production.selectedVideoJobId ? videos.find(job => job.id === production.selectedVideoJobId) : videos.find(job => job.status !== 'completed' || productionVideoDecision(production, job, nodes) !== 'accepted')
  return production.kind === 'video' && job?.status === 'pending' && !job.submitted ? job : undefined
}

/** 起始方式只授权输入策略，不授权生成或验收产物。 */
export function productionStartMatches(job: ProductionJob) {
  const choice = job.startChoice, media = job.media
  if (!choice || choice.method === 'paused' || media?.kind !== 'video' || media.mode !== choice.mode) return false
  const first = productionFirstFrame(job)
  if (choice.method === 'text') return media.mode === 'text_to_video' && media.references.length === 0
  const refs = media.references
  if (media.mode === 'last_frame_to_video') return refs.length === 1 && refs[0]?.role === 'last_frame'
  if (media.mode === 'image_to_video' && (refs.length !== 1 || refs[0]?.role !== 'first_frame')) return false
  if (media.mode === 'first_last_to_video' && (refs.length !== 2 || refs.filter(ref => ref.role === 'first_frame').length !== 1 || refs.filter(ref => ref.role === 'last_frame').length !== 1)) return false
  if (media.mode === 'reference_image_to_video' && (refs.some(ref => ref.role !== 'reference_image') || refs.filter(ref => ref.primary).length !== 1)) return false
  if (choice.method === 'previous_tail') return Boolean(first?.tailOfJobId && first.tailOfJobId === job.continuity?.previousVideoJobId)
  return Boolean(first && !first.tailOfJobId)
}

