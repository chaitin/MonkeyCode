/**
 * [INPUT]: 依赖会话摘要和协议定义的项目排序规则。
 * [OUTPUT]: 提供会话名称、时间分组、项目任务排序及项目文件夹投影。
 * [POS]: 会话列表的纯投影；侧栏与搜索弹窗共用时间和名称规则。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { DEFAULT_PROJECT_SORT, type ProjectSort } from '@monkeyai/protocol'
import type { SessionSummary } from './types'

// 侧栏会话分组的纯函数（搜索弹窗也按同样的时间段分组）：置顶跨项目排最前，归档收在最后，其余按最近活动分桶；项目下只显示既不置顶也不归档的任务。
// 子代理的子会话不进侧栏，从父会话的任务面板和工具卡进入。

export type TimeGroupKey = 'today' | 'yesterday' | 'week' | 'older'

export interface SessionGroups {
  /** 置顶：跨项目，按最近活动排序 */
  pinned: SessionSummary[]
  /** 不属于项目、未置顶、未归档的会话，按最近活动分桶 */
  time: { key: TimeGroupKey; items: SessionSummary[] }[]
  /** 归档：按归档时间倒序 */
  archived: SessionSummary[]
}

export const isArchived = (s: SessionSummary) => Boolean(s.archivedAt)
export const isPinned = (s: SessionSummary) => Boolean(s.pinned) && !isArchived(s)

/** 侧栏和搜索弹窗里显示的会话名：没有标题时用工作区目录名，默认工作区没有可读的目录名，用调用方给的文案 */
export const sessionLabel = (s: { title: string; cwd: string; id: string; isDefaultWorkspace?: boolean }, fallback = '') =>
  s.title || (s.isDefaultWorkspace ? fallback : s.cwd.split('/').pop() || s.id)

const time = (value?: string) => Date.parse(value ?? '') || 0
export const byRecent = (a: SessionSummary, b: SessionSummary) => time(b.updatedAt) - time(a.updatedAt)

/** 按最近活动落进哪一段：今天、昨天、过去 7 天、更早；侧栏分组和搜索弹窗用同一把尺子 */
export function timeGroupOf(s: SessionSummary, now = Date.now()): TimeGroupKey {
  const day = 24 * 60 * 60 * 1000
  const start = new Date(now)
  start.setHours(0, 0, 0, 0)
  const startOfToday = start.getTime()
  const t = time(s.updatedAt)
  if (t >= startOfToday) return 'today'
  if (t >= startOfToday - day) return 'yesterday'
  if (t >= startOfToday - 7 * day) return 'week'
  return 'older'
}

/** 项目下显示的任务：置顶和归档的各归各的分组；排序按项目自己记的方式，没记过就是最近活动在前 */
export function projectTasks(sessions: SessionSummary[], projectId: string, sort: ProjectSort = DEFAULT_PROJECT_SORT): SessionSummary[] {
  const [field, direction] = sort.split('-')
  const at = (s: SessionSummary) => time(field === 'created' ? s.createdAt : s.updatedAt)
  const sign = direction === 'asc' ? -1 : 1
  return sessions
    .filter((s) => s.projectId === projectId && !s.parent && !isPinned(s) && !isArchived(s))
    // 时间相同（同一秒建的两个任务）时按 id 定序，否则每次渲染的顺序都可能不一样
    .sort((a, b) => sign * (at(b) - at(a)) || a.id.localeCompare(b.id))
}

export function groupSessions(sessions: SessionSummary[], inProject: (s: SessionSummary) => boolean, now = Date.now()): SessionGroups {
  const buckets: Record<TimeGroupKey, SessionSummary[]> = { today: [], yesterday: [], week: [], older: [] }
  const pinned: SessionSummary[] = []
  const archived: SessionSummary[] = []
  for (const s of [...sessions].sort(byRecent)) {
    if (s.parent) continue
    if (isArchived(s)) archived.push(s)
    else if (isPinned(s)) pinned.push(s)
    else if (inProject(s)) continue
    else buckets[timeGroupOf(s, now)].push(s)
  }
  archived.sort((a, b) => time(b.archivedAt ?? undefined) - time(a.archivedAt ?? undefined) || byRecent(a, b))
  return {
    pinned,
    time: (Object.keys(buckets) as TimeGroupKey[]).map((key) => ({ key, items: buckets[key] })).filter((g) => g.items.length > 0),
    archived,
  }
}

export interface ProjectFolder<P> {
  project: P
  items: SessionSummary[]
}

/** 全局分组里按项目再收一层：项目文件夹按其中最靠前的会话排在前面，不属于项目的会话跟在后面 */
export function splitByProject<P extends { id: string }>(items: SessionSummary[], projects: P[]): { folders: ProjectFolder<P>[]; loose: SessionSummary[] } {
  const folders = new Map<string, ProjectFolder<P>>()
  const loose: SessionSummary[] = []
  for (const s of items) {
    const project = s.projectId ? projects.find((p) => p.id === s.projectId) : undefined
    if (!project) {
      loose.push(s)
      continue
    }
    const folder = folders.get(project.id) ?? { project, items: [] }
    folder.items.push(s)
    folders.set(project.id, folder)
  }
  return { folders: [...folders.values()], loose }
}
