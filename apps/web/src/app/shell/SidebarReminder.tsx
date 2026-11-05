/**
 * [INPUT]: 依赖会话投影、session-status 规则、SessionStatusBadge 的运行圆点与翻译。
 * [OUTPUT]: 提供行尾蓝色运行圆点与纯文字提醒、会话提醒选择器及折叠组汇总；数量只统计当前显示类别。
 * [POS]: 侧栏提醒的展示适配层；读取现有 attention，不生成通知或改写已读状态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { useSessions, type SessionSummary } from '@/features/sessions/store'
import { badgeOrder, hasPendingStyleChoice, rollupBadgeStatus, sessionBadgeStatus, type SidebarStatus } from '@/features/sessions/session-status'
import { SessionStatusBadge } from '@/features/sessions/SessionStatus'
import { hasRunningAgents } from '@/features/sessions/attention'

type SessionsSnapshot = ReturnType<typeof useSessions.getState>

/** 会话行显示执行中、待处理请求与未读结果；后台子代理沿用执行中，中断不显示。 */
export const badgeOf = (s: SessionSummary, state: SessionsSnapshot) => {
  const view = state.views[s.id]
  return sessionBadgeStatus(s.status, !!view?.ask, !!view?.question || hasPendingStyleChoice(view?.toolCalls), state.attention[s.id], s.agentsRunning ?? hasRunningAgents(view))
}

interface BadgeRollup {
  status: SidebarStatus
  /** 悬停说明：每种状态各有几个，按紧急程度排 */
  summary: string
  count: number
}

/**
 * 折叠的项目和归档文件夹汇总执行状态及四类提醒；展开后由会话行展示，组标题不重复提醒。
 * 订阅结果编码成一串计数，内容没变就不重渲染。
 */
export function useBadgeRollups(groups: SessionSummary[][]): (BadgeRollup | null)[] {
  const { t } = useTranslation()
  const encoded = useSessions((state) => groups.map((sessions) => {
    const rollup = rollupBadgeStatus(sessions.map((s) => badgeOf(s, state)))
    return rollup ? badgeOrder.map((status) => rollup.counts[status] ?? 0).join(',') : ''
  }).join(';'))
  return useMemo(() => encoded.split(';').map((entry) => {
    if (!entry) return null
    const counts = entry.split(',').map(Number)
    const status = badgeOrder[counts.findIndex((count) => count > 0)]
    if (!status) return null
    const summary = badgeOrder
      .flatMap((candidate, index) => (counts[index] ? [t('projects.statusCount', { count: counts[index], label: t(`status.${candidate}`) })] : []))
      .join(t('errors.listSeparator'))
    return { status, summary, count: counts[badgeOrder.indexOf(status)]! }
  }), [encoded, t])
}

/** 名称由父按钮的无障碍标签提供；视觉隐藏提醒时仍可读出状态。 */
export function SidebarReminder({ status, count = 1 }: { status: SidebarStatus; count?: number }) {
  const { t } = useTranslation()
  return <span className="sidebar-status" data-status={status} aria-hidden="true">
    {status === 'running' ? <SessionStatusBadge status="running" compact pulse /> : <>
      {t(`status.${status}`)}{count > 1 && <span className="sidebar-status-count">{count}</span>}
    </>}
  </span>
}
