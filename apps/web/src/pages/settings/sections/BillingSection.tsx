/**
 * [INPUT]: 依赖当前账号、会话就绪状态、登录入口与积分视图及同步组件。
 * [OUTPUT]: 导出 BillingRefresh 和 BillingSection，提供积分刷新、展示与重新登录。
 * [POS]: 积分设置页；页面挂载期间运行积分同步，离开页面即卸载。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { RefreshIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
import { useAuth } from '@/entities/account/store'
import { useSessions } from '@/features/sessions/store'
import { useSignIn } from '@/features/auth/useSignIn'
import { BillingPanel } from '@/features/billing/BillingPanel'
import { BillingSync } from '@/features/billing/BillingSync'
import { useBilling } from '@/features/billing/store'
import { formatBillingDate } from '@/features/billing/format'

/** 与其他设置页一致，刷新操作放在页面标题右侧。 */
export function BillingRefresh() {
  const { t, i18n } = useTranslation()
  const ready = useSessions(s => s.ready)
  const overview = useBilling(s => s.overview)
  const loading = useBilling(s => s.overviewLoading || s.entriesLoading)
  const refresh = () => {
    const state = useBilling.getState()
    void state.refreshOverview(true)
    if (state.page === 1) void state.loadEntries()
    else state.setPage(1)
  }
  return <Tooltip>
    <TooltipTrigger render={<Button type="button" variant="ghost" size="icon-sm" onClick={refresh} disabled={!ready || loading} aria-label={t('billing.refresh')} />}>
      {loading ? <Spinner /> : <HugeiconsIcon icon={RefreshIcon} size={16} />}
    </TooltipTrigger>
    <TooltipContent side="bottom" align="end">
      <div className="space-y-1">
        <p>{t('billing.refresh')}</p>
        {overview && <p>{t('billing.updatedAt', { date: formatBillingDate(overview.fetchedAt, i18n.language, true) })}</p>}
      </div>
    </TooltipContent>
  </Tooltip>
}

export function BillingSection() {
  const { t } = useTranslation()
  const ready = useSessions(s => s.ready)
  const account = useAuth(s => s.account)
  const signIn = useSignIn()
  const busy = useRef(false)
  useEffect(() => { busy.current = signIn.busy }, [signIn.busy])
  useEffect(() => () => { if (busy.current) signIn.cancel() }, [signIn.cancel])
  const reauthenticate = () => {
    if (!account || signIn.busy) return
    void signIn.signIn(account.server).then(result => {
      if (result === 'same') { void useBilling.getState().refreshOverview(true); void useBilling.getState().loadEntries() }
    })
  }
  return <>
    {signIn.busy && <div role="status" className="flex flex-wrap items-center gap-3 text-sm"><span>{t('login.browserHint')}</span><Button variant="link" size="sm" onClick={signIn.cancel}>{t('login.cancel')}</Button></div>}
    {signIn.error && <p role="alert" className="text-sm text-destructive">{signIn.error}</p>}
    <BillingPanel ready={ready} onSignIn={reauthenticate} signingIn={signIn.busy} />
    {/* 积分只在这一页展示，同步也只在页面打开期间运行 */}
    <BillingSync ready={ready} />
  </>
}
