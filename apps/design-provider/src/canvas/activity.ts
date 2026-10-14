import type { CanvasActivityNotification } from '@monkeyai/protocol'

type ActivityKind = CanvasActivityNotification['tasks'][number]['kind']

/** 临时任务锁独立于用户的 node.locked；嵌套任务结束不能释放外层任务的目标。 */
export class CanvasActivity {
  private readonly sessions = new Map<string, Map<symbol, { nodeIds: string[]; kind: ActivityKind }>>()
  notify?: (value: CanvasActivityNotification) => void
  private revision = Date.now()

  snapshot(sessionId: string): CanvasActivityNotification {
    return { sessionId, revision: this.revision, tasks: this.tasks(sessionId) }
  }

  private publish(sessionId: string): void {
    this.revision = Math.max(Date.now(), this.revision + 1)
    this.notify?.(this.snapshot(sessionId))
  }

  tasks(sessionId: string): CanvasActivityNotification['tasks'] {
    const tasks = new Map<string, ActivityKind>()
    for (const task of this.sessions.get(sessionId)?.values() ?? []) {
      for (const nodeId of task.nodeIds) {
        if (tasks.get(nodeId) !== 'generating') tasks.set(nodeId, task.kind)
      }
    }
    return [...tasks].map(([nodeId, kind]) => ({ nodeId, kind }))
  }

  assertIdle(sessionId: string, nodeIds: string[]): void {
    const busy = new Set(this.tasks(sessionId).map(task => task.nodeId))
    if (nodeIds.some(id => busy.has(id))) throw new Error('canvas_node_busy')
  }

  async run<T>(sessionId: string, nodeIds: string[], kind: ActivityKind, work: () => Promise<T>, exclusive = true): Promise<T> {
    const ids = [...new Set(nodeIds)]
    if (!ids.length) return work()
    if (exclusive) this.assertIdle(sessionId, ids)
    let active = this.sessions.get(sessionId)
    if (!active) this.sessions.set(sessionId, active = new Map())
    const token = Symbol()
    active.set(token, { nodeIds: ids, kind })
    this.publish(sessionId)
    try { return await work() }
    finally {
      active.delete(token)
      if (this.sessions.get(sessionId) === active) {
        if (!active.size) this.sessions.delete(sessionId)
        this.publish(sessionId)
      }
    }
  }

  forget(sessionId: string): void {
    this.sessions.delete(sessionId)
    this.publish(sessionId)
  }
}
