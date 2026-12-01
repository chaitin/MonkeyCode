/**
 * [INPUT]: 依赖资源分享的逐项回执、接收者名称与当前窗口语言。
 * [OUTPUT]: 按用户和分组展示实际授权结果与可复制的审核单号。
 * [POS]: 通用分享弹窗和整库权限表单共用的提交结果。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { ReviewBadge, ReviewTicket } from '../ReviewFeedback'
import type { ResourceShareOutcome } from '@monkeyai/protocol'

export type NamedShareOutcome = ResourceShareOutcome & { name: string }

export function ShareOutcomeList({ items }: { items: NamedShareOutcome[] }) {
  if (!items.length) return null
  return <ul role="status" className="review-records">{items.map(item =>
    <li className="review-record" key={[item.resource_type, item.resource_id, item.subject_type, item.subject_id].join('/')}>
      <div className="review-target"><bdi>{item.name}</bdi><ReviewBadge status={item.status} outcome /></div>
      <ReviewTicket id={item.approval_id} />
    </li>,
  )}</ul>
}
