import { storyboardDuration, type CanvasDocument, type CanvasNode } from '@monkeyai/protocol'

/** 普通画布编辑也必须同步来源分镜账本；视频操作的输入快照始终不变。 */
export function synchronizeStoryboardEdits(before: CanvasDocument, nodes: CanvasNode[]): CanvasNode[] {
  const previous = new Map(before.nodes.map(node => [node.id, node]))
  const current = new Map(nodes.map(node => [node.id, node]))
  return nodes.map(root => {
    if (root.type !== 'text' || root.production?.kind !== 'storyboard') return root
    const oldRoot = previous.get(root.id)
    // production 的显式原子操作已经负责更新账本，不能在中间步骤重复失效或增加版本。
    if (oldRoot?.type !== 'text' || JSON.stringify(oldRoot.production) !== JSON.stringify(root.production)) return root
    const production = structuredClone(root.production)
    const removed = new Set<string>()
    let changed = false
    for (const job of production.jobs) {
      if (job.kind !== 'storyboard' || job.inputContent !== undefined) continue
      const oldNode = previous.get(job.nodeId), node = current.get(job.nodeId)
      if (oldNode?.type !== 'text') continue
      if (!node) { removed.add(job.id); changed = true; continue }
      if (node.type !== 'text' || node.content === oldNode.content) continue
      changed = true
      const durationMs = storyboardDuration(node.content)
      if (durationMs === undefined) delete job.durationMs
      else job.durationMs = durationMs
      job.status = node.content.trim() ? 'completed' : 'pending'
      delete job.timingReview
      delete job.error
    }
    if (!changed) return root
    production.jobs = production.jobs.filter(job => !removed.has(job.id))
    for (const job of production.jobs) job.dependsOn = job.dependsOn.filter(id => !removed.has(id))
    production.jobs.filter(job => job.kind === 'storyboard').sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).forEach((job, index) => { job.order = index + 1 })
    production.sealed = false
    production.revision++
    delete production.confirmation
    return { ...root, production }
  })
}
