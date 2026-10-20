import { normalize, sep } from 'node:path'
import type { CanvasDocument, TextCanvasNode } from '@monkeyai/protocol'

/** 无明确独立目标的分镜生成仍须走制作流程；已知独立素材不受无关制作记录影响。 */
export function requireStoryboardProduction(document: CanvasDocument, args: Record<string, unknown> = {}) {
  const roots = document.nodes.filter((node): node is TextCanvasNode => node.type === 'text' && Boolean(node.production))
  const storyboards = document.nodes.filter((node): node is TextCanvasNode => node.type === 'text' && node.textRole === 'storyboard')
  if (!roots.length && !storyboards.length) return
  const managedIds = new Set([...roots.map(root => root.id), ...storyboards.flatMap(node => [node.id, ...(node.sourceNodeId ? [node.sourceNodeId] : [])])])
  for (const root of roots) for (const job of [...root.production!.jobs, ...(root.production!.revisions ?? []).flatMap(revision => revision.baseJobs)]) {
    managedIds.add(job.nodeId)
    if (job.videoReview?.tailFrame) managedIds.add(job.videoReview.tailFrame.nodeId)
    const media = [job.media, ...job.previousAttempts?.map(attempt => attempt.media) ?? []]
    for (const item of media) for (const ref of item?.kind === 'image' ? item.reference ? [item.reference] : [] : item?.references ?? []) if (ref.nodeId) managedIds.add(ref.nodeId)
    for (const attempt of job.previousAttempts ?? []) {
      managedIds.add(attempt.nodeId)
      if (attempt.review.tailFrame) managedIds.add(attempt.review.tailFrame.nodeId)
    }
  }
  const managedGroups = new Set(document.nodes.filter(node => managedIds.has(node.id) && node.groupId).map(node => node.groupId))
  const references = Array.isArray(args.references) ? args.references.map(ref => ref && typeof ref === 'object' ? ref.source_path : undefined) : []
  const sources = new Set([args.source_path, ...references].filter((path): path is string => typeof path === 'string').map(path => normalize(path).split(sep).join('/')))
  const targets = document.nodes.filter(node => node.id === args.anchor_node_id || 'source' in node && sources.has(`.monkeyai/design/${document.id}/${node.source}`))
  if (targets.length && targets.every(node => !managedIds.has(node.id) && !managedGroups.has(node.groupId))) return
  const rootIds = roots.length ? roots.map(root => root.id) : [...new Set(storyboards.map(node => node.sourceNodeId).filter((id): id is string => Boolean(id)))]
  throw new Error(`storyboard_media_requires_production:${JSON.stringify({ root_ids: rootIds, guidance: '改用canvas_production并按read.next_action执行。已有文稿和素材复用；旧分镜尚无制作记录时先登记，不猜测采用状态。每段先分组，首帧验收后单独确认视频生成，结果上画布由用户决定采用或重做。' })}`)
}
