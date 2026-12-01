/**
 * [INPUT]: 依赖账号作者清单、授权与审核快照、查询生命周期和界面语言。
 * [OUTPUT]: 作者卡片按需打开送审详情，分享记录区分申请状态和生效权限。设备目录缺失时保留只读清单，后台重读时保留已展开的审核记录。
 * [POS]: 六类资源的管理视图。草稿行由分区注入作者编辑入口，分享记录不参与授权计算。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowDown01Icon, PencilEdit02Icon } from '@hugeicons/core-free-icons'
import { AuthorReview, ReviewBadge, ReviewComment, ReviewTicket } from './ReviewFeedback'
import { ROOT_GROUP_ID, type ResourceRecipients, type ShareableResourceType } from '@monkeyai/protocol'
import type { MemberResourceItem, ResourceShareState } from '@monkeyai/protocol/resource-reviews'
import { useKnowledgeQuery } from '@/features/settings/useKnowledgeQuery'
import { ResourcePolicyContext } from './ResourcePolicy'

export const ResourceReviewContext = createContext<{
  inventory: ReadonlyMap<string, MemberResourceItem>
  error?: unknown
  refresh?: () => void
  readShares?: (kind: ShareableResourceType, id: string, unpublished: boolean) => Promise<ResourceShareState | null>
}>({ inventory: new Map() })

export const DraftRowsContext = createContext<MemberResourceItem[]>([])

export function useDraftRows(mine: boolean, text = '', defaults = false, catalogIds?: ReadonlySet<string>, searchPageIds?: ReadonlySet<string>) {
  const { inventory } = useContext(ResourceReviewContext)
  const words = text.normalize('NFKC').trim().toLocaleLowerCase().split(/\s+/u)
  const entries = [...inventory.values()]
  const missing = (item: MemberResourceItem) => catalogIds ? !catalogIds.has(item.id) : !item.effective
  const rows = mine && !defaults ? entries.filter(item => {
    const name = item.name.normalize('NFKC').toLocaleLowerCase()
    if (!words.every(word => name.includes(word))) return false
    if (searchPageIds?.has(item.id)) return false
    return missing(item) || Boolean(searchPageIds && text.trim() && item.status)
  }) : []
  return { extra: entries.filter(missing).length, rows }
}

function ReviewError({ retry }: { retry?: () => void }) {
  const { t } = useTranslation()
  return <p role="alert" className="text-sm text-destructive">{t('settings.resources.sharing.reviewLoadFailed')} <button className="underline" type="button" onClick={retry}>{t('settings.resources.sharing.retry')}</button></p>
}

export function DraftReadError() {
  const { error, refresh } = useContext(ResourceReviewContext)
  return error ? <ReviewError retry={refresh} /> : null
}

export function DraftStatus({ id, name, fallback }: { id?: string; name?: string; fallback?: MemberResourceItem }) {
  const draft = useContext(ResourceReviewContext).inventory.get(id ?? '') ?? fallback
  if (!draft?.status) return null
  return <AuthorReview compact status={draft.status} id={draft.approvalId} reason={draft.reason} effective={draft.effective}
    submittedName={draft.effective && draft.name !== name ? draft.name : undefined} />
}

export function OwnerInventoryFallback() {
  const { t } = useTranslation()
  const { inventory } = useContext(ResourceReviewContext)
  return <>
    <DraftReadError />
    {inventory.size > 0 && <section className="space-y-2">
      <h3>{t('settings.resources.categories.mine')}</h3>
      <ul className="resource-list"><DraftRows rows={[...inventory.values()]} /></ul>
    </section>}
  </>
}

export function DraftRows({ rows, onEdit }: { rows: MemberResourceItem[]; onEdit?: (id: string) => void }) {
  const { kind } = useContext(ResourcePolicyContext)
  const { t } = useTranslation()
  const batchSize = 30
  const [limit, setLimit] = useState(batchSize)
  return <>{rows.slice(0, limit).map(draft => <li key={draft.id} className="resource-card review-draft">
    <div className="review-title review-card-heading">
      <h3><span className="resource-item-title">{draft.name}</span></h3>
      {draft.status ? <DraftStatus id={draft.id} name={draft.name} fallback={draft} /> : <ReviewBadge status="published" />}
    </div>
    <div className="review-actions">
      {kind && <DraftShareHistory kind={kind} id={draft.id} />}
      {draft.status && onEdit && <button className="review-edit" type="button" onClick={() => onEdit(draft.id)}><HugeiconsIcon icon={PencilEdit02Icon} size={14} aria-hidden="true" />{t('settings.common.edit')}</button>}
    </div>
  </li>)}
    {rows.length > limit && <li><button type="button" className="text-sm underline" onClick={() => setLimit(value => value + batchSize)}>{t('settings.resources.showMore')}</button></li>}
  </>
}

function DraftShareHistory({ kind, id }: { kind: ShareableResourceType; id: string }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" className="review-disclosure" aria-expanded={open} onClick={() => setOpen(!open)}>{t('settings.resources.sharing.reviewHistory')}<HugeiconsIcon icon={ArrowDown01Icon} size={14} aria-hidden="true" /></button>
    {open && <div className="review-expanded"><DraftShareDetails kind={kind} id={id} /></div>}
  </>
}

function DraftShareDetails({ kind, id }: { kind: ShareableResourceType; id: string }) {
  const { t } = useTranslation()
  const history = useShareHistory(kind, id)
  if (history.loading && history.data === undefined) return <p role="status">{t('settings.resources.sharing.loading')}</p>
  if (!history.error && history.supported === false) return <p>{t('settings.resources.sharing.historyUnsupported')}</p>
  if (!history.error && !history.data?.length && !history.pending?.length) return <p>{t('settings.resources.sharing.noReviews')}</p>
  return <ShareHistory history={history} showHeading={false} />
}

export function useShareHistory(kind: ShareableResourceType, id: string, legacyRecipients?: (kind: ShareableResourceType, id: string) => Promise<ResourceRecipients>) {
  const { readShares, inventory } = useContext(ResourceReviewContext)
  const unpublished = inventory.get(id)?.effective === false
  const load = useCallback(async () => {
    const snapshot = await readShares?.(kind, id, unpublished)
    if (snapshot) return { ...snapshot, supported: true }
    return { reviews: [], pending: undefined, directAccess: undefined, recipients: await legacyRecipients?.(kind, id), supported: false }
  }, [readShares, kind, id, unpublished, legacyRecipients])
  const query = useKnowledgeQuery(load)
  const refresh = query.refresh
  useEffect(() => {
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [refresh])
  return { ...query, kind, data: query.data?.reviews, pending: query.data?.pending, directAccess: query.data?.directAccess, recipients: query.data?.recipients, supported: query.data?.supported }
}

export function reviewTargetKey(approval: string, target: { subject_type: string; subject_id: string }) {
  return [approval, target.subject_type, target.subject_id].join('/')
}

export function ShareHistory({ history, names, showHeading = true }: { history: ReturnType<typeof useShareHistory>; names?: ReadonlyMap<string, string>; showHeading?: boolean }) {
  const { t } = useTranslation()
  const current = new Map(history.pending?.map(item => [reviewTargetKey(item.approval_id, item), item]))
  const historyKeys = new Set(history.data?.flatMap(review => review.targets.map(target => reviewTargetKey(review.id, target))))
  const currentOnly = (history.pending ?? []).filter(item => !historyKeys.has(reviewTargetKey(item.approval_id, item)))
  return <>
    {Boolean(history.error) && <ReviewError retry={history.refresh} />}
    {Boolean(history.data?.length || currentOnly.length) && <section className="review-history">
      {showHeading && <h3>{t('settings.resources.sharing.reviewHistory')}</h3>}
      <ul className="review-records">{history.data?.map(review => <li key={review.id} className="review-record">
        <div className="review-status-line"><ReviewBadge status={review.status} /><span>{t('settings.resources.sharing.' + (review.action === 'permissions' ? 'permissionRequest' : 'shareRequest'))}</span></div>
        {review.targets.map(target => {
          const entry = current.get(reviewTargetKey(review.id, target))
          const subject = target.subject_type + '/' + target.subject_id
          const effective = entry ? entry.effective_access_level : history.directAccess?.has(subject) ? history.directAccess.get(subject) : history.directAccess ? null : undefined
          const waiting = history.pending === undefined ? review.waiting : entry?.status === 'waiting_for_content'
          const name = target.subject_type === 'group' && target.subject_id === ROOT_GROUP_ID ? t('settings.resources.sharing.rootGroup')
            : entry?.name || names?.get(target.subject_type + '/' + target.subject_id) || t('settings.resources.sharing.' + target.subject_type) + ' · ' + target.subject_id
          return <div className="review-target" key={target.subject_type + '/' + target.subject_id}>
            <bdi>{name}</bdi>
            {target.withdrawn ? <ReviewBadge status="revoked" outcome /> : waiting && <ReviewBadge status="waiting_for_content" outcome />}
            {target.type === 'kb' && <ShareAccess requested={entry?.requested_access_level ?? target.access_level} effective={effective} />}
          </div>
        })}
        <ReviewComment reason={review.reason} rejected={review.status === 'rejected'} />
        <ReviewTicket id={review.id} />
      </li>)}{currentOnly.map(item => <li className="review-record" key={reviewTargetKey(item.approval_id, item)}>
        <ReviewBadge status={item.status} outcome />
        <div className="review-target"><bdi>{item.subject_type === 'group' && item.subject_id === ROOT_GROUP_ID ? t('settings.resources.sharing.rootGroup') : item.name || item.subject_id}</bdi>
          {history.kind === 'kb' && <ShareAccess requested={item.requested_access_level} effective={item.effective_access_level} />}</div>
        <ReviewTicket id={item.approval_id} />
      </li>)}</ul>
    </section>}
  </>
}

function ShareAccess({ requested, effective }: { requested: string; effective?: string | null }) {
  const { t } = useTranslation()
  return <div className="review-access"><span>{t('settings.resources.sharing.requestedAccess')} · {t('settings.knowledgeBases.access.' + requested)}</span>
    {effective !== undefined && <span>{t('settings.resources.sharing.currentAccess')} · {effective ? t('settings.knowledgeBases.access.' + effective) : t('settings.resources.sharing.noAccess')}</span>}</div>
}
