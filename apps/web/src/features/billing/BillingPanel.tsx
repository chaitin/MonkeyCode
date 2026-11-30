/**
 * [INPUT]: 依赖积分状态、CreditBalance、格式化函数、共享 UI 和十语交易词表。
 * [OUTPUT]: 提供 BillingPanel 与 BillingError，展示积分概览、筛选、交易明细、当地页码和重试入口。
 * [POS]: 积分设置页的内容组件；通过 store 读取数据，由页面提供重新登录动作，工作台已提示账号失效时收起相同提示。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useId, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowLeft01Icon, ArrowRight01Icon, Copy01Icon, InformationCircleIcon } from '@hugeicons/core-free-icons'
import { toast } from 'sonner'
import { BILLING_CATEGORIES, type CreditEntry } from '@monkeyai/protocol'
import { Badge } from '@monkeyai/ui/components/badge'
import { Button } from '@monkeyai/ui/components/button'
import { Card, CardAction, CardDescription, CardFooter, CardHeader, CardTitle } from '@monkeyai/ui/components/card'
import { Field, FieldLabel } from '@monkeyai/ui/components/field'
import { Input } from '@monkeyai/ui/components/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@monkeyai/ui/components/table'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
import { creditStatus, defaultBillingFilters, formatBillingDate, formatCredits } from './format'
import { useBilling, type EntriesIssue } from './store'
import { CreditBalance } from './CreditBalance'

export function BillingError({ issue, retry, onSignIn, disabled, scope = 'overview' }: { issue: EntriesIssue; retry(): void; onSignIn(): void; disabled: boolean; scope?: 'overview' | 'entries' }) {
  const { t } = useTranslation()
  const invalid = issue === 'invalid_dates' || issue === 'search_too_long'
  return (
    <div role="status" className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
      <span>{t(`billing.errors.${scope === 'entries' && issue === 'unsupported' ? 'entriesUnsupported' : issue}`)}</span>
      {!invalid && <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={issue === 'unauthorized' ? onSignIn : retry}>{t(issue === 'unauthorized' ? 'billing.signIn' : 'billing.retry')}</Button>}
    </div>
  )
}

/** 说明跟随字段标题，正文只保留数据与需要处理的状态。 */
function HintLabel({ label, hint }: { label: string; hint: ReactNode }) {
  const { t } = useTranslation()
  return (
    <span className="inline-flex items-center gap-1">
      {label}
      <Tooltip>
        <TooltipTrigger render={<Button type="button" variant="ghost" size="icon-xs" className="size-5 text-muted-foreground" aria-label={t('billing.explain', { label })} />}>
          <HugeiconsIcon icon={InformationCircleIcon} size={13} />
        </TooltipTrigger>
        <TooltipContent align="start" className="max-w-[min(22rem,calc(100vw-2rem))] leading-relaxed">{hint}</TooltipContent>
      </Tooltip>
    </span>
  )
}

function FilterSelect<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string }[]; onChange(value: T): void }) {
  const id = useId()
  return (
    <Field className="min-w-0 gap-1.5">
      <FieldLabel htmlFor={id} className="text-xs font-normal text-muted-foreground">{label}</FieldLabel>
      <Select value={value} items={options} onValueChange={v => { if (v !== null) onChange(v) }}>
        <SelectTrigger id={id} className="billing-filter-select w-full" size="sm"><SelectValue /></SelectTrigger>
        <SelectContent alignItemWithTrigger={false} align="start">{options.map(option => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent>
      </Select>
    </Field>
  )
}

function BillingFiltersForm() {
  const { t } = useTranslation()
  const filters = useBilling(s => s.filters)
  const setFilters = useBilling(s => s.setFilters)
  const [search, setSearch] = useState(filters.content)
  const searchId = useId(), fromId = useId(), untilId = useId()
  useEffect(() => { setSearch(filters.content) }, [filters.content])
  useEffect(() => {
    if (search === filters.content) return
    const timer = setTimeout(() => setFilters({ content: search }), 300)
    return () => clearTimeout(timer)
  }, [search, filters.content, setFilters])
  const items = <T extends string>(values: readonly T[], prefix: string) => values.map(value => ({ value, label: t(prefix + value) }))
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3 @3xl:grid-cols-[8rem_minmax(0,1fr)_7rem_8rem]">
        <FilterSelect label={t('billing.period')} value={filters.period} options={items(['today', '7d', '30d', 'all', 'custom'] as const, 'billing.periods.')} onChange={period => setFilters({ period })} />
        <Field className="min-w-0 gap-1.5">
          <FieldLabel htmlFor={searchId} className="text-xs font-normal text-muted-foreground">{t('billing.item')}</FieldLabel>
          <Input id={searchId} type="search" className="h-8" value={search} placeholder={t('billing.search')} onChange={e => setSearch(e.target.value)} />
        </Field>
        <FilterSelect label={t('billing.category')} value={filters.category} options={items(['all', ...BILLING_CATEGORIES] as const, 'billing.categories.')} onChange={category => setFilters({ category })} />
        <FilterSelect label={t('billing.entryType')} value={filters.entryType} options={items(['all', 'charge', 'refund'] as const, 'billing.entryTypes.')} onChange={entryType => setFilters({ entryType })} />
      </div>
      {filters.period === 'custom' && <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field className="gap-1.5"><FieldLabel htmlFor={fromId} className="text-xs font-normal text-muted-foreground">{t('billing.from')}</FieldLabel><Input id={fromId} type="date" value={filters.from} onChange={e => setFilters({ from: e.target.value })} /></Field>
        <Field className="gap-1.5"><FieldLabel htmlFor={untilId} className="text-xs font-normal text-muted-foreground">{t('billing.until')}</FieldLabel><Input id={untilId} type="date" value={filters.until} onChange={e => setFilters({ until: e.target.value })} /></Field>
      </div>}
    </div>
  )
}

function Detail({ label, children }: { label: ReactNode; children: ReactNode }) {
  return <div className="grid gap-1 sm:grid-cols-[8rem_minmax(0,1fr)] sm:gap-4"><dt className="text-muted-foreground">{label}</dt><dd className="min-w-0 break-all select-text">{children}</dd></div>
}

function EntryRow({ entry }: { entry: CreditEntry }) {
  const { t, i18n } = useTranslation()
  const [open, setOpen] = useState(false)
  const detailId = useId()
  const delta = formatCredits(entry.credit_delta, i18n.language, true)
  return (
    <>
      <TableRow className="cursor-pointer [&_td]:select-text" onClick={event => {
        const selection = window.getSelection()
        if (selection && !selection.isCollapsed && (event.currentTarget.contains(selection.anchorNode) || event.currentTarget.contains(selection.focusNode))) return
        setOpen(!open)
      }}>
        <TableCell className="w-40 ps-4 text-xs text-muted-foreground @max-lg:hidden">
          <time dateTime={entry.occurred_at}>{formatBillingDate(entry.occurred_at, i18n.language)}</time>
        </TableCell>
        <TableCell className="min-w-32 whitespace-normal py-3 @max-lg:ps-4">
          <bdi>{entry.item_name}</bdi>
          {entry.entry_type === 'refund' && <Badge variant="outline" className="ms-2">{t('billing.entryTypes.refund')}</Badge>}
          <time className="mt-1 block text-xs text-muted-foreground @lg:hidden" dateTime={entry.occurred_at}>{formatBillingDate(entry.occurred_at, i18n.language)}</time>
        </TableCell>
        <TableCell className="w-16 @max-sm:hidden"><Badge variant="secondary">{t(`billing.categories.${entry.category}`, { defaultValue: entry.category })}</Badge></TableCell>
        <TableCell className="text-end tabular-nums"><bdi dir="ltr">{delta}</bdi></TableCell>
        <TableCell className="w-10 pe-3">
          <Button type="button" variant="ghost" size="icon-xs" aria-label={t('billing.entryLabel', { name: entry.item_name, delta })} aria-expanded={open} aria-controls={open ? detailId : undefined} onClick={event => { event.stopPropagation(); setOpen(!open) }}>
            <HugeiconsIcon icon={ArrowRight01Icon} size={14} className={open ? 'rotate-90' : 'rtl:rotate-180'} />
          </Button>
        </TableCell>
      </TableRow>
      {open && <TableRow className="bg-muted/20 hover:bg-muted/20">
        <TableCell colSpan={5} className="whitespace-normal p-4">
          <dl id={detailId} className="space-y-2 text-xs">
            <Detail label={t('billing.occurredAt')}>{formatBillingDate(entry.occurred_at, i18n.language, true)}</Detail>
            <Detail label={t('billing.category')}>{t(`billing.categories.${entry.category}`, { defaultValue: entry.category })}</Detail>
            <Detail label={t('billing.entryType')}>{t(`billing.entryTypes.${entry.entry_type}`, { defaultValue: entry.entry_type })}</Detail>
            <Detail label={t('billing.delta')}><bdi dir="ltr">{delta}</bdi></Detail>
            <Detail label={<HintLabel label={t('billing.balanceAfter')} hint={t('billing.balanceAfterHint')} />}><bdi dir="ltr">{formatCredits(entry.balance_after, i18n.language)}</bdi></Detail>
            {entry.mode && <Detail label={t('billing.mode')}>{t(`billing.modes.${entry.mode}`, { defaultValue: entry.mode })}</Detail>}
            {entry.transaction_id && <Detail label={t('billing.transaction')}>
              <bdi dir="ltr" className="font-mono">{entry.transaction_id}</bdi>
              <Button variant="ghost" size="icon-xs" className="ms-1" aria-label={t('billing.copyTransaction')} title={t('billing.copyTransaction')} onClick={() => {
                void navigator.clipboard.writeText(entry.transaction_id!).then(() => toast.success(i18n.t('billing.copied'))).catch(() => toast.error(i18n.t('billing.copyFailed')))
              }}><HugeiconsIcon icon={Copy01Icon} size={14} /></Button>
            </Detail>}
          </dl>
        </TableCell>
      </TableRow>}
    </>
  )
}

export function BillingPanel({ ready, onSignIn, signingIn = false, loginNotice = false }: { ready: boolean; onSignIn(): void; signingIn?: boolean; loginNotice?: boolean }) {
  const { t, i18n } = useTranslation()
  const overview = useBilling(s => s.overview), overviewIssue = useBilling(s => s.overviewIssue), overviewLoading = useBilling(s => s.overviewLoading)
  const entries = useBilling(s => s.entries), entriesIssue = useBilling(s => s.entriesIssue), entriesLoading = useBilling(s => s.entriesLoading), entriesStale = useBilling(s => s.entriesStale)
  const filters = useBilling(s => s.filters), page = useBilling(s => s.page)
  const refreshOverview = useBilling(s => s.refreshOverview), loadEntries = useBilling(s => s.loadEntries), setPage = useBilling(s => s.setPage), setFilters = useBilling(s => s.setFilters)
  useEffect(() => { if (ready) void refreshOverview(true) }, [ready, refreshOverview])
  useEffect(() => { if (ready) void loadEntries() }, [ready, filters, page, loadEntries])
  const refreshEntries = () => { if (page === 1) void loadEntries(); else setPage(1) }
  const status = overview && !overviewIssue ? creditStatus(overview) : 'normal'
  const pages = entries ? Math.max(1, Math.min(100_000, Math.ceil(entries.total / entries.page_size))) : page
  const filtered = filters.content.trim() || filters.category !== 'all' || filters.entryType !== 'all' || filters.period !== '30d'
  return (
    <div className="@container min-w-0 space-y-6">
      <section className="space-y-3" aria-label={t('billing.overview')}>
        {!ready && <p role="status" className="text-sm text-muted-foreground">{t('billing.connecting')}</p>}
        {overviewIssue && !(loginNotice && overviewIssue === 'unauthorized') && <BillingError issue={overviewIssue} retry={() => void refreshOverview(true)} onSignIn={onSignIn} disabled={!ready || overviewLoading || signingIn} />}
        {overview ? <Card className="gap-0 py-0 shadow-none">
          <CardHeader className="gap-2 py-5">
            <CardDescription><HintLabel label={t('billing.balance')} hint={t('billing.balanceHint')} /></CardDescription>
            <CardTitle className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <CreditBalance value={overview.account.balance} />
              {overviewIssue && <Badge variant="outline" className="ms-1">{t('billing.stale')}</Badge>}
            </CardTitle>
            {/* 只剩余额和额度两项，额度放在同一行右侧，不再单独占一行 */}
            <CardAction className="self-center text-end">
              <dl className="min-w-0">
                <dt className="flex justify-end text-xs text-muted-foreground">
                  <HintLabel label={t('billing.quota')} hint={t('billing.periodEnds', { date: formatBillingDate(overview.account.period_end_at, i18n.language, true) })} />
                </dt>
                <dd className="mt-1 break-all text-base font-medium tabular-nums select-text"><bdi dir="ltr">{formatCredits(overview.account.quota, i18n.language)}</bdi></dd>
              </dl>
            </CardAction>
          </CardHeader>
          {status !== 'normal' && <CardFooter className="border-t py-3"><p role="status" className="text-xs text-muted-foreground">{t(`billing.status.${status}`)}</p></CardFooter>}
        </Card> : overviewLoading ? <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner />{t('billing.loading')}</div> : null}
      </section>

      <section className="space-y-4" aria-label={t('billing.entries')}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-medium"><HintLabel label={t('billing.entries')} hint={t('billing.entriesHint')} /></h3>
          {entriesStale && <Button variant="link" size="sm" className="h-auto p-0 text-xs" disabled={!ready || entriesLoading} onClick={refreshEntries}>{t('billing.recordsUpdated')}</Button>}
        </div>
        <BillingFiltersForm />
        {entriesIssue && !(loginNotice && entriesIssue === 'unauthorized') && Boolean(entries?.items.length) && <BillingError scope="entries" issue={entriesIssue} retry={() => void loadEntries()} onSignIn={onSignIn} disabled={!ready || entriesLoading || signingIn} />}
        {entriesLoading && entries && <div role="status" className="flex items-center gap-2 text-xs text-muted-foreground"><Spinner />{t('billing.loading')}</div>}
        <div className="overflow-hidden rounded-lg border" aria-busy={entriesLoading}>
          <Table aria-label={t('billing.entries')}>
            <TableHeader>
              <TableRow className="bg-muted/30 hover:bg-muted/30">
                <TableHead className="ps-4 text-start text-xs font-normal text-muted-foreground @max-lg:hidden">{t('billing.time')}</TableHead>
                <TableHead className="text-start text-xs font-normal text-muted-foreground @max-lg:ps-4">{t('billing.item')}</TableHead>
                <TableHead className="text-start text-xs font-normal text-muted-foreground @max-sm:hidden">{t('billing.category')}</TableHead>
                <TableHead className="text-end text-xs font-normal text-muted-foreground">{t('billing.delta')}</TableHead>
                <TableHead className="w-10"><span className="sr-only">{t('billing.details')}</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {entries?.items.length ? entries.items.map(entry => <EntryRow key={entry.id} entry={entry} />) : <TableRow className="hover:bg-transparent">
                <TableCell colSpan={5} className="whitespace-normal px-4 py-10">
                  {loginNotice && entriesIssue === 'unauthorized' ? null : entriesIssue ? <BillingError scope="entries" issue={entriesIssue} retry={() => void loadEntries()} onSignIn={onSignIn} disabled={!ready || entriesLoading || signingIn} /> :
                    <div className="flex flex-col items-center gap-2 text-sm text-muted-foreground">
                      <p>{t(!ready ? 'billing.connecting' : entriesLoading || !entries ? 'billing.loading' : 'billing.empty')}</p>
                      {entries && filtered && <Button variant="link" size="sm" onClick={() => setFilters(defaultBillingFilters())}>{t('billing.clearFilters')}</Button>}
                    </div>}
                </TableCell>
              </TableRow>}
            </TableBody>
          </Table>
        </div>
        {entries && <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
          <span>{t('billing.total', { count: entries.total })}</span>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="icon-sm" aria-label={t('billing.previous')} disabled={!ready || entriesLoading || page <= 1} onClick={() => setPage(page - 1)}><HugeiconsIcon icon={ArrowLeft01Icon} size={14} className="rtl:rotate-180" /></Button>
            <bdi dir="ltr" className="tabular-nums">{page.toLocaleString(i18n.language)} / {pages.toLocaleString(i18n.language)}</bdi>
            <Button variant="outline" size="icon-sm" aria-label={t('billing.next')} disabled={!ready || entriesLoading || page >= pages} onClick={() => setPage(page + 1)}><HugeiconsIcon icon={ArrowRight01Icon} size={14} className="rtl:rotate-180" /></Button>
          </div>
        </div>}
      </section>
    </div>
  )
}
