/**
 * [INPUT]: 依赖审核状态、原始意见、当前语言和共享 Popover 的焦点与定位。
 * [OUTPUT]: 作者卡片以状态按钮打开意见和单号，编辑器直接展示同一份详情。
 * [POS]: 资源目录、分享历史与分享回执共用的展示组件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowDown01Icon, CancelCircleIcon, CheckmarkCircle02Icon, Clock01Icon, InformationCircleIcon, RemoveCircleIcon } from '@hugeicons/core-free-icons'
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@monkeyai/ui/components/popover'
import type { ResourceShareOutcome } from '@monkeyai/protocol'
import type { MemberReview } from '@monkeyai/protocol/resource-reviews'
import { ToolCopyButton } from '@/shared/ui/ToolCopyButton'
import './resource-review.css'

type ReviewStatus = MemberReview['status'] | ResourceShareOutcome['status'] | 'published'
const icons = {
  pending: Clock01Icon, rejected: CancelCircleIcon, approved: CheckmarkCircle02Icon, published: CheckmarkCircle02Icon,
  effective: CheckmarkCircle02Icon, denied: CancelCircleIcon, waiting_for_content: Clock01Icon,
  revoked: RemoveCircleIcon, unconfirmed: InformationCircleIcon,
}

export function ReviewBadge({ status, outcome = false }: { status: ReviewStatus; outcome?: boolean }) {
  const { t } = useTranslation()
  const key = status === 'published' ? 'published' : (outcome ? 'outcome.' : 'review.') + status
  return <span className="review-badge" data-status={status}><HugeiconsIcon icon={icons[status]} size={14} aria-hidden="true" />{t('settings.resources.sharing.' + key)}</span>
}

export function ReviewComment({ reason, rejected }: { reason: string; rejected: boolean }) {
  const { t } = useTranslation()
  if (!reason.trim()) return rejected ? <p className="review-no-comment">{t('settings.resources.sharing.noComment')}</p> : null
  return <div className="review-comment"><span>{t('settings.resources.sharing.comment')}</span><p dir="auto">{reason}</p></div>
}

export function ReviewTicket({ id }: { id?: string | null }) {
  const { t } = useTranslation()
  if (!id) return null
  return <div className="review-ticket">
    <span>{t('settings.resources.sharing.ticket')}</span>
    <span className="review-ticket-value"><bdi dir="ltr">{id}</bdi>
      <ToolCopyButton text={id} label={t('settings.resources.sharing.copyTicket')} className="review-copy" /></span>
  </div>
}

export function AuthorReview({ status, reason, id, effective, submittedName, compact = false }: {
  status: 'pending' | 'rejected'; reason: string; id?: string | null; effective: boolean; submittedName?: string; compact?: boolean
}) {
  const { t } = useTranslation()
  const scope = effective ? 'revision' : 'firstPublication'
  const details = <>
    {submittedName && <p className="review-submitted-name">{t('settings.resources.sharing.submittedName')} <bdi>{submittedName}</bdi></p>}
    <ReviewComment reason={reason} rejected={status === 'rejected'} />
    <ReviewTicket id={id} />
  </>
  if (compact) {
    const label = t(`settings.resources.sharing.cardReview.${scope}.${status}`)
    return <Popover>
      <PopoverTrigger className="review-badge review-trigger" data-status={status}>
        {label}<HugeiconsIcon icon={ArrowDown01Icon} size={12} aria-hidden="true" />
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={6} className="review-popover">
        <PopoverTitle>{label}</PopoverTitle>
        {details}
      </PopoverContent>
    </Popover>
  }
  return <div className="review-summary">
    <div className="review-status-line"><ReviewBadge status={status} /><span>{t('settings.resources.sharing.' + scope)}</span></div>
    {details}
  </div>
}
