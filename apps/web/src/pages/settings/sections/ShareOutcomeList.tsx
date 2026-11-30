/**
 * [INPUT]: 依赖资源分享的逐项回执、接收者名称与当前窗口语言。
 * [OUTPUT]: 按用户和分组展示实际授权结果与可复制的审核单号。
 * [POS]: 通用分享弹窗和整库权限表单共用的提交结果。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import type { ResourceShareOutcome } from '@monkeyai/protocol'

export type NamedShareOutcome = ResourceShareOutcome & { name: string }

export function ShareOutcomeList({ items }: { items: NamedShareOutcome[] }) {
  const { t } = useTranslation()
  if (!items.length) return null
  return <ul role="status" className="max-h-72 space-y-1 overflow-auto text-sm">{items.map(item =>
    <li key={item.subject_type + '/' + item.subject_id}>
      <bdi>{item.name}</bdi> · {t('settings.resources.sharing.outcome.' + item.status)}
      {item.approval_id && <> · <bdi className="select-text">{item.approval_id}</bdi></>}
    </li>,
  )}</ul>
}
