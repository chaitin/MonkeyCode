/**
 * [INPUT]: 依赖 ACP 列表查询、连接代次、设计负载转换与摘要读写入口。
 * [OUTPUT]: 提供会话摘要增删改与合并读取，重放读取期间的变更；创建回执仅补缺项。
 * [POS]: 侧栏列表同步边界；并发读取共用请求，断线与账号切换丢弃旧快照。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { SessionInfo } from '@agentclientprotocol/sdk'
import type { SessionAgent, SessionParent } from '@monkeyai/protocol'
import { connect, methods } from '@/services/acp'
import { designFromPayload } from '@/entities/design-canvas/design-state'
import type { Connection } from './connection'
import type { SessionStatus, SessionSummary } from './types'

function fromList(s: SessionInfo): SessionSummary {
  const meta = s._meta as typeof s._meta & { capabilities?: Record<string, Record<string, unknown>> }
  const design = designFromPayload(meta?.capabilities?.design, s.sessionId)
  return {
    id: s.sessionId,
    projectId: typeof meta?.projectId === 'string' ? meta.projectId : undefined,
    cwd: s.cwd,
    isDefaultWorkspace: meta?.isDefaultWorkspace === true,
    title: s.title ?? '',
    ...(meta?.titleSource === 'user' || meta?.titleSource === 'agent' || meta?.titleSource === 'prompt' ? { titleSource: meta.titleSource } : {}),
    status: (meta?.status ?? 'idle') as SessionStatus,
    ...(typeof meta?.agentsRunning === 'boolean' ? { agentsRunning: meta.agentsRunning } : {}),
    ...(typeof meta?.createdAt === 'string' ? { createdAt: meta.createdAt } : {}),
    updatedAt: s.updatedAt ?? '',
    ...(meta?.pinned === true ? { pinned: true } : {}),
    ...(typeof meta?.archivedAt === 'string' ? { archivedAt: meta.archivedAt } : {}),
    ...(meta?.parent ? { parent: meta.parent as SessionParent } : {}),
    ...(meta?.agent ? { agent: meta.agent as SessionAgent } : {}),
    ...(design ? { design } : {}),
  }
}

type Change = (sessions: SessionSummary[]) => SessionSummary[]
interface Options { get(): SessionSummary[]; set(sessions: SessionSummary[]): void; connection: Connection }

export function createSessionList({ get, set, connection }: Options) {
  let loading: { epoch: number; changes: Change[]; promise: Promise<void> } | null = null
  const change = (update: Change) => {
    if (loading && connection.current(loading.epoch)) loading.changes.push(update)
    set(update(get()))
  }
  return {
    patch: (id: string, patch: Partial<SessionSummary>) => change(sessions => sessions.map(s => s.id === id ? { ...s, ...patch } : s)),
    ensure: (summary: SessionSummary) => change(sessions => sessions.some(s => s.id === summary.id) ? sessions : [summary, ...sessions]),
    remove: (ids: Set<string>) => change(sessions => sessions.filter(s => !ids.has(s.id))),
    clear: () => { loading = null },
    refresh: (): Promise<void> => {
      const epoch = connection.epoch()
      if (loading?.epoch === epoch) return loading.promise
      const read = { epoch, changes: [] as Change[], promise: Promise.resolve() }
      loading = read
      read.promise = (async () => {
        try {
          const agent = await connect()
          if (!connection.current(epoch) || loading !== read) return
          const result = await agent.request(methods.agent.session.list, {})
          if (!connection.current(epoch) || loading !== read) return
          set(read.changes.reduce((sessions, update) => update(sessions), result.sessions.map(fromList)))
        } finally {
          if (loading === read) loading = null
        }
      })()
      return read.promise
    },
  }
}
