/**
 * [INPUT]: 依赖统计状态查询与国际化文案。
 * [OUTPUT]: 提供会话统计同步状态组件。
 * [POS]: 账号设置的只读统计说明；不持有凭据。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ReportingStatus as Status } from '@monkeyai/protocol'
import { getReportingStatus } from '@/services/reporting'

export function ReportingStatus({ ready }: { ready: boolean }) {
  const { t, i18n } = useTranslation()
  const [status, setStatus] = useState<Status | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!ready) return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const refresh = async () => {
      try {
        const next = await getReportingStatus()
        if (active) { setStatus(next); setFailed(false) }
      } catch { if (active) setFailed(true) }
      if (active) timer = setTimeout(() => { void refresh() }, 5000)
    }
    void refresh()
    return () => { active = false; clearTimeout(timer) }
  }, [ready])
  if (!ready || !status || (!status.enabled && status.pendingSessions === 0 && status.heldSessions === 0 && !status.warning)) return null
  const updated = status.lastSuccess ? new Date(status.lastSuccess).toLocaleString(i18n.language) : null
  return <section className="flex flex-col gap-2" aria-label={t('reporting.title')}>
    <h3 className="text-sm font-medium">{t('reporting.title')}</h3>
    <p className="text-xs text-muted-foreground">{t(!status.policyKnown ? 'reporting.loadingPolicy' : status.enabled ? 'reporting.description' : 'reporting.paused')}</p>
    <p className="text-xs" role="status">{status.heldSessions ? t('reporting.held') : status.pendingSessions ? t('reporting.pending', { count: status.pendingTurns, sessions: status.pendingSessions }) : t('reporting.synced')}</p>
    {updated && <p className="text-xs text-muted-foreground">{t('reporting.updated', { date: updated })}</p>}
    {!status.heldSessions && (failed || status.error || status.warning) && <p role="status" className="text-xs text-muted-foreground">{t('reporting.retry')}</p>}
  </section>
}
