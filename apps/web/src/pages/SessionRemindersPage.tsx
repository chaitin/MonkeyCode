/**
 * [INPUT]: 依赖当前设备协商的会话读取通道和 React Router。
 * [OUTPUT]: 展示独立设备保存的会话提醒，并链接到来源聊天。
 * [POS]: 云电脑任务列表下的旧提醒区，也供只读连接作为独立页面打开。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'
import { SidebarTrigger, useSidebar } from '@monkeyai/ui/components/sidebar'
import { connect } from '@/services/acp'
import { clientSessionReads } from '@/services/acp/session-reads'
import { ruleText } from '@/features/schedules/rule-text'
import { SchedulePlanCard } from './SchedulePlanCard'
import './schedules.css'

export function SessionRemindersPage({ embedded = false }: { embedded?: boolean }) {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const { open, isMobile } = useSidebar()
  const [revision, refresh] = useState(0)
  const [data, setData] = useState<Awaited<ReturnType<typeof clientSessionReads.readReminders>> | null>(null)
  const [error, setError] = useState(false)

  useEffect(() => {
    let active = true
    let pending = false
    async function load() {
      if (pending) return
      pending = true
      try {
        const result = await clientSessionReads.readReminders(await connect())
        if (active) { setData(result); setError(false) }
      } catch {
        if (active) setError(true)
      } finally { pending = false }
    }
    const onVisible = () => { if (!document.hidden) void load() }
    void load()
    window.addEventListener('focus', onVisible)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      active = false
      window.removeEventListener('focus', onVisible)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [revision])

  if (embedded && !error && !data?.items.length && !data?.unreadable) return null
  const Container = embedded ? 'section' : 'main'
  const Heading = embedded ? 'h2' : 'h1'
  return <Container className={embedded ? 'mt-6' : 'schedule-page'}>
    <header className="schedule-header">
      {!embedded && (isMobile || !open) && <SidebarTrigger className="schedule-sidebar-toggle" aria-label={t('nav.showSidebar')} />}
      <Heading>{t('schedule.legacyReminders')}</Heading>
      <button type="button" className="schedule-create" onClick={() => refresh(n => n + 1)}>{t('schedule.refresh')}</button>
    </header>
    <p className="my-4 text-muted-foreground">{t('schedule.sessionRemindersHelp')}</p>
    {error && <p role="alert">{t('schedule.failedRead')}</p>}
    {data && data.unreadable > 0 && <p role="alert">{t('schedule.sessionRemindersPartial', { count: data.unreadable })}</p>}
    {!data && !error && <p role="status" className="schedule-empty">{t('schedule.loading')}</p>}
    {data && data.items.length === 0 && !data.unreadable && !error && <p className="schedule-empty">{t('schedule.empty')}</p>}
    <section className="schedule-grid">
      {data?.items.map(item => {
        const name = item.prompt.trim().split('\n')[0] || item.prompt
        const when = item.next > 0 ? new Date(item.next).toLocaleString(i18n.language, { timeZoneName: 'short' }) : ''
        return <SchedulePlanCard key={item.sessionId + '/' + item.id} name={name} prompt={item.prompt} controls={null} timeHint={when}
          frequency={item.rule.startsWith('cron:') ? item.rule.slice(5) : ruleText(item.rule, i18n.language, t)}
          nextLabel={when && !item.stopped ? t('schedule.plannedTime') : undefined}
          next={item.stopped ? t('schedule.reminderStopped') : when || t('schedule.noNext')}
          open={() => void navigate('/sessions/' + encodeURIComponent(item.sessionId))} />
      })}
    </section>
  </Container>
}
