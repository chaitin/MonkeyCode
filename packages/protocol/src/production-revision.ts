import type { CanvasProduction, ProductionJob } from './production.ts'
import type { CanvasDocument, ImageCanvasNode } from './design-canvas.ts'
import { validProductionVideoSettings, type ProductionVideoSettings } from './production-confirmation.ts'
import { productionVideoTail, validProductionVideoReview, type ProductionVideoInput } from './production-video-review.ts'

export interface ProductionRevisionFrame {
  kind: 'original' | 'current_start' | 'previous_tail' | 'next_start' | 'image' | 'new_image' | 'none'
  nodeId?: string
  prompt?: string
}
export interface ProductionRevisionPlan {
  targetJobId: string
  /** 不传则只替换目标段；传入则同时重做从该段开始的后续，可保留中间段。 */
  continueFromJobId?: string
  instructions: string
  first: ProductionRevisionFrame
  last: ProductionRevisionFrame
  settings: ProductionVideoSettings
  durationSeconds: number
}
export interface ProductionRevisionFrameInput { side: 'first' | 'last'; jobId: string; input: ProductionVideoInput; captureMs: number }
export interface ProductionRevision {
  id: string
  createdAt: number
  status: 'planning' | 'working' | 'completed' | 'superseded'
  plan: ProductionRevisionPlan
  replacedJobIds: string[]
  /** 完整旧任务图保留来源与已接单请求；画布旧节点及工程不覆盖。 */
  baseJobs: ProductionJob[]
  frameInputs: ProductionRevisionFrameInput[]
  firstReference?: { nodeId?: string; jobId?: string; tailOfJobId?: string }
  lastReference?: { nodeId?: string; jobId?: string }
}
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const id = (v: unknown): v is string => typeof v === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(v)
/** 已提交素材的原首帧绑定原请求，不能沿稳定job ID重新解析到前段的新版本。 */
export function productionOriginalFirstFrame(production: CanvasProduction, job: ProductionJob, document: CanvasDocument): ImageCanvasNode | undefined {
  const refs = job.media?.kind === 'video' ? job.media.references : []
  const index = refs.findIndex(ref => ref.role === 'first_frame' || ref.role === 'reference_image' && ref.primary)
  if (job.submitted?.kind === 'video') {
    const submitted = job.submitted.references
    const first = submitted[index]?.role === 'first_frame' || submitted[index]?.role === 'reference_image' ? submitted[index] : submitted.find(ref => ref.role === 'first_frame') ?? (submitted.filter(ref => ref.role === 'reference_image').length === 1 ? submitted.find(ref => ref.role === 'reference_image') : undefined)
    if (!first) return undefined
    const images = document.nodes.filter((node): node is ImageCanvasNode => node.type === 'image' && !node.empty && Boolean(node.source) && `.monkeyai/design/${document.id}/${node.source}` === first.source_path)
    return images.find(node => job.referenceSources?.[node.id] === node.source) ?? images[0]
  }
  const first = refs[index]
  if (!first) return undefined
  if (Object.keys(job.referenceSources ?? {}).length) {
    const versions = [...production.jobs, ...(production.revisions ?? []).flatMap(revision => revision.baseJobs)]
    const ids = first.nodeId ? [first.nodeId] : versions.filter(job => job.id === (first.jobId ?? first.tailOfJobId)).flatMap(job => first.tailOfJobId ? job.videoReview?.tailFrame ? [job.videoReview.tailFrame.nodeId] : [] : [job.nodeId])
    let binding = ids.map(nodeId => ({ nodeId, source: job.referenceSources![nodeId] })).find(binding => binding.source)
    if (!binding && refs.length === 1) {
      const sources = [...new Set(Object.values(job.referenceSources!).filter(source => document.nodes.some(node => node.type === 'image' && !node.empty && node.source === source)))]
      if (sources.length === 1) binding = { nodeId: '', source: sources[0]! }
    }
    if (!binding) return undefined
    const images = document.nodes.filter((node): node is ImageCanvasNode => node.type === 'image' && !node.empty && node.source === binding!.source)
    return images.find(node => node.id === binding.nodeId) ?? images[0]
  }
  const nodeId = first.tailOfJobId ? productionVideoTail(production, first.tailOfJobId, document.nodes)?.id : first.nodeId ?? production.jobs.find(job => job.id === first.jobId)?.nodeId
  const node = document.nodes.find((node): node is ImageCanvasNode => node.id === nodeId && node.type === 'image' && !node.empty && Boolean(node.source))
  return node && (job.referenceSources?.[node.id] === undefined || job.referenceSources[node.id] === node.source) ? node : undefined
}
export function validProductionRevisionPlan(v: unknown): v is ProductionRevisionPlan {
  if (!record(v) || Object.keys(v).some(key => !['targetJobId', 'continueFromJobId', 'instructions', 'first', 'last', 'settings', 'durationSeconds'].includes(key)) || !id(v.targetJobId) || v.continueFromJobId !== undefined && !id(v.continueFromJobId) || typeof v.instructions !== 'string' || !v.instructions.trim() || v.instructions.length > 2000 || !validProductionVideoSettings(v.settings) || !v.settings.mode || !Number.isInteger(v.durationSeconds) || Number(v.durationSeconds) < 4 || Number(v.durationSeconds) > 15) return false
  return ['first', 'last'].every(side => {
    const frame = v[side]
    if (!record(frame) || Object.keys(frame).some(key => !['kind', 'nodeId', 'prompt'].includes(key)) || !(side === 'first' ? ['original', 'current_start', 'previous_tail', 'image', 'new_image', 'none'] : ['next_start', 'image', 'new_image', 'none']).includes(String(frame.kind))) return false
    return (frame.kind === 'image' ? id(frame.nodeId) : frame.nodeId === undefined) && (frame.kind === 'new_image' ? typeof frame.prompt === 'string' && !!frame.prompt.trim() && frame.prompt.length <= 20000 : frame.prompt === undefined)
  })
}
export function validProductionRevisionFrameInput(v: unknown): v is ProductionRevisionFrameInput {
  return record(v) && Object.keys(v).every(key => ['side', 'jobId', 'input', 'captureMs'].includes(key)) && ['first', 'last'].includes(String(v.side)) && id(v.jobId) && record(v.input) && validProductionVideoReview({ input: v.input, decision: 'rejected' }) && Number.isFinite(v.captureMs) && Number(v.captureMs) >= Number(v.input.trimStartMs) && Number(v.captureMs) < Number(v.input.trimEndMs)
}
/** 帧的来源绑定整段实际输入及精确入点，不能换成计划图或文件零点。 */
export function sameProductionRevisionFrame(a: ProductionRevisionFrameInput, b: ProductionRevisionFrameInput): boolean {
  if (!validProductionRevisionFrameInput(a) || !validProductionRevisionFrameInput(b) || a.side !== b.side || a.jobId !== b.jobId || a.captureMs !== b.captureMs) return false
  return (['nodeId', 'source', 'durationMs', 'trimStartMs', 'trimEndMs', 'cutMs'] as const).every(key => a.input[key] === b.input[key]) && a.input.members.length === b.input.members.length && a.input.members.every((member, index) => (['shotId', 'sourceStartMs', 'sourceEndMs'] as const).every(key => member[key] === b.input.members[index]![key]))
}
