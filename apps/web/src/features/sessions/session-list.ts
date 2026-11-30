/**
 * [INPUT]: 依赖 ACP 列表查询、连接代次、设计负载转换与摘要读写入口。
 * [OUTPUT]: 提供含专家身份与命令、子代理运行标记的会话摘要增删改与合并读取，重放读取期间的变更并按配置版本保护专家身份；创建回执仅补缺项。 精简目标状态按持久版本合并。
 * [POS]: 侧栏列表同步边界；普通并发读取共用请求，计划归属变更可强制重读，断线与账号切换丢弃旧快照。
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
  const card = cardPreview(meta?.card)
  return {
    id: s.sessionId,
    ...(meta?.scheduledSession === true ? { scheduledSession: true } : {}),
    ...(meta?.previousScheduleSession === true ? { previousScheduleSession: true } : {}),
    ...(typeof meta?.schedulePlanId === 'string' && typeof meta.scheduleRunId === 'string'
      ? { schedulePlanId: meta.schedulePlanId, scheduleRunId: meta.scheduleRunId } : {}),
    expertId: typeof meta?.expertId === 'string' ? meta.expertId : undefined,
    configurationRevision: typeof meta?.configurationRevision === 'number' ? meta.configurationRevision : undefined,
    projectId: typeof meta?.projectId === 'string' ? meta.projectId : undefined,
    cwd: s.cwd,
    isDefaultWorkspace: meta?.isDefaultWorkspace === true,
    title: s.title ?? '',
    ...(meta?.titleSource === 'user' || meta?.titleSource === 'agent' || meta?.titleSource === 'prompt' ? { titleSource: meta.titleSource } : {}),
    status: (meta?.status ?? 'idle') as SessionStatus,
    goalSummary: meta?.goalSummary as SessionSummary['goalSummary'],
    ...(typeof meta?.processesRunning === 'boolean' ? { processesRunning: meta.processesRunning } : {}),
    ...(typeof meta?.agentsRunning === 'boolean' ? { agentsRunning: meta.agentsRunning } : {}),
    ...(typeof meta?.createdAt === 'string' ? { createdAt: meta.createdAt } : {}),
    updatedAt: s.updatedAt ?? '',
    ...(typeof meta?.readAt === 'string' ? { readAt: meta.readAt } : {}),
    ...(meta?.pinned === true ? { pinned: true } : {}),
    ...(typeof meta?.archivedAt === 'string' ? { archivedAt: meta.archivedAt } : {}),
    ...(meta?.parent ? { parent: meta.parent as SessionParent } : {}),
    ...(meta?.agent ? { agent: meta.agent as SessionAgent } : {}),
    ...(design ? { design } : {}),
    ...(card ? { card } : {}),
  }
}

function cardPreview(value: unknown): SessionSummary['card'] {
  if (!value || typeof value !== 'object') return undefined
  const card = value as { text?: unknown; attachments?: unknown }
  const text = typeof card.text === 'string' ? card.text : ''
  const attachments = Array.isArray(card.attachments) ? card.attachments.filter((name): name is string => typeof name === 'string' && name !== '') : []
  return text || attachments.length ? { ...(text ? { text } : {}), ...(attachments.length ? { attachments } : {}) } : undefined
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
    patch: (id: string, patch: Partial<SessionSummary>) => change(sessions => sessions.map(s => {
      if (s.id !== id) return s
      const { expertId, configurationRevision, goalSummary, ...rest } = patch
      const goal = Object.hasOwn(patch, 'goalSummary') && (!goalSummary || !s.goalSummary || goalSummary.state_version >= s.goalSummary.state_version) ? { goalSummary } : {}
      return { ...s, ...rest, ...goal, ...((configurationRevision ?? 0) >= (s.configurationRevision ?? 0) && Object.hasOwn(patch, 'expertId') ? { expertId, configurationRevision } : {}) }
    })),
    ensure: (summary: SessionSummary) => change(sessions => sessions.some(s => s.id === summary.id) ? sessions : [summary, ...sessions]),
    remove: (ids: Set<string>) => change(sessions => sessions.filter(s => !ids.has(s.id))),
    clear: () => { loading = null },
    refresh: (force = false): Promise<void> => {
      const epoch = connection.epoch()
      if (!force && loading?.epoch === epoch) return loading.promise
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
