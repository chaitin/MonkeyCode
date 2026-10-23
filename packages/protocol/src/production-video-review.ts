/**
 * [INPUT]: 依赖 design-canvas 的画布节点与 production 的制作任务类型。
 * [OUTPUT]: 提供视频复核类型、校验、输入快照、镜序、裁剪取帧时刻与尾帧查询。
 * [POS]: protocol 的视频复核纯函数；以当前素材快照核验记录，不读取或解码素材。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { CanvasNode, ImageCanvasNode, VideoCanvasNode } from './design-canvas.ts'
import type { CanvasProduction, ProductionJob } from './production.ts'

export interface ProductionVideoInput {
  nodeId: string
  source: string
  durationMs: number
  trimStartMs: number
  trimEndMs: number
  members: Array<{ shotId: string; sourceStartMs: number; sourceEndMs: number }>
  cutMs: number
}
export interface ProductionVideoReview {
  input: ProductionVideoInput
  decision: 'accepted' | 'rejected'
  tailFrame?: { nodeId: string; source: string; captureMs: number }
}
export interface ProductionVideoAttempt { nodeId: string; source: string; submitted?: ProductionJob['submitted']; media: NonNullable<ProductionJob['media']>; review: ProductionVideoReview }
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const id = (value: unknown) => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value)
const source = (value: unknown) => typeof value === 'string' && value.length > 0 && value.length <= 512 && !value.includes('..') && !value.startsWith('/')
export function validProductionVideoReview(value: unknown): value is ProductionVideoReview {
  if (!record(value) || Object.keys(value).some(key => !['input', 'decision', 'tailFrame'].includes(key)) || !['accepted', 'rejected'].includes(String(value.decision)) || !record(value.input)) return false
  const input = value.input
  if (Object.keys(input).some(key => !['nodeId', 'source', 'durationMs', 'trimStartMs', 'trimEndMs', 'members', 'cutMs'].includes(key)) || !id(input.nodeId) || !source(input.source) || !Number.isFinite(input.durationMs) || Number(input.durationMs) <= 0 || !Number.isFinite(input.trimStartMs) || Number(input.trimStartMs) < 0 || !Number.isFinite(input.trimEndMs) || Number(input.trimEndMs) > Number(input.durationMs) || Number(input.trimEndMs) <= Number(input.trimStartMs) || !Array.isArray(input.members) || !input.members.length || input.members.length > 200) return false
  if (!input.members.every(m => record(m) && id(m.shotId) && Number.isFinite(m.sourceStartMs) && Number(m.sourceStartMs) >= 0 && Number.isFinite(m.sourceEndMs) && Number(m.sourceEndMs) > Number(m.sourceStartMs))) return false
  if (input.cutMs !== input.members.at(-1)?.sourceEndMs) return false
  if (value.decision === 'accepted' && (!value.tailFrame || !productionVideoCapturable(input as unknown as ProductionVideoInput))) return false
  return value.tailFrame === undefined || record(value.tailFrame) && id(value.tailFrame.nodeId) && source(value.tailFrame.source) && value.tailFrame.captureMs === productionTailCaptureMs(input as unknown as ProductionVideoInput)
}

/** 按最终镜序而非素材时间排序，取实际最后使用区间的出点。 */
export function productionVideoInput(production: CanvasProduction, job: ProductionJob, nodes: CanvasNode[]): ProductionVideoInput | undefined {
  const node = nodes.find((node): node is VideoCanvasNode => node.id === job.nodeId && node.type === 'video' && !node.empty)
  if (!node?.source || !node.durationMs || !job.members?.length || job.outputSource && node.source !== job.outputSource) return undefined
  const order = new Map(production.jobs.filter(job => job.kind === 'storyboard').map(job => [job.id, job.order ?? 0]))
  const members = structuredClone(job.members).sort((a, b) => (order.get(a.shotId) ?? Infinity) - (order.get(b.shotId) ?? Infinity))
  const input: ProductionVideoInput = { nodeId: node.id, source: node.source, durationMs: node.durationMs, trimStartMs: node.trimStartMs ?? 0, trimEndMs: node.trimEndMs ?? node.durationMs, members, cutMs: members.at(-1)!.sourceEndMs }
  return validProductionVideoReview({ input, decision: 'rejected' }) ? input : undefined
}
export const productionVideoCapturable = (input: ProductionVideoInput) => input.members.every(member => member.sourceStartMs >= input.trimStartMs && member.sourceEndMs <= input.trimEndMs)
export const productionTailCaptureMs = (input: ProductionVideoInput) => Math.max(input.members.at(-1)!.sourceStartMs, input.cutMs - 1)
export const sameProductionVideoInput = (a: ProductionVideoInput, b: ProductionVideoInput) => JSON.stringify(a) === JSON.stringify(b)
export function productionVideoDecision(production: CanvasProduction, job: ProductionJob, nodes: CanvasNode[]): 'accepted' | 'rejected' | undefined {
  if (job.kind !== 'video' || job.status !== 'completed' || !job.videoReview) return undefined
  const input = productionVideoInput(production, job, nodes)
  if (!input || !sameProductionVideoInput(input, job.videoReview.input)) return undefined
  if (job.videoReview.decision === 'rejected') return 'rejected'
  return productionVideoTail(production, job.id, nodes) ? 'accepted' : undefined
}
export function productionVideoTail(production: CanvasProduction, jobId: string, nodes: CanvasNode[]): ImageCanvasNode | undefined {
  const job = production.jobs.find(job => job.id === jobId), review = job?.videoReview
  if (!job || job.status !== 'completed' || review?.decision !== 'accepted' || !review.tailFrame) return undefined
  const input = productionVideoInput(production, job, nodes)
  if (!input || !sameProductionVideoInput(input, review.input)) return undefined
  return nodes.find((node): node is ImageCanvasNode => node.id === review.tailFrame!.nodeId && node.type === 'image' && !node.empty && node.source === review.tailFrame!.source)
}
export function productionPreviousVideo(production: CanvasProduction, job: ProductionJob): ProductionJob | undefined {
  const videos = productionVideoOrder(production), index = videos.findIndex(video => video.id === job.id)
  return index > 0 ? videos[index - 1] : undefined
}
export const productionVideoOrder = (production: CanvasProduction) => {
  const order = new Map(production.jobs.filter(job => job.kind === 'storyboard').map(job => [job.id, job.order ?? 0]))
  return production.jobs.filter(job => job.kind === 'video').sort((a, b) => Math.min(...(a.members ?? []).map(m => order.get(m.shotId) ?? Infinity)) - Math.min(...(b.members ?? []).map(m => order.get(m.shotId) ?? Infinity)))
}
