/**
 * [INPUT]: 依赖六类资源的账号策略、当前分区与窗口语言。
 * [OUTPUT]: 为资源入口提供写入与扩大共享的操作状态和审核提示。
 * [POS]: 六类资源表单共用的展示边界，最终状态由提交回执确定。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createContext, useContext } from 'react'
import { useTranslation } from 'react-i18next'
import type { ShareableResourceType } from '@monkeyai/protocol'
import type { MemberResourcePolicy } from '@monkeyai/protocol/member-resource-policy'

export const ResourcePolicyContext = createContext<{
  policy?: MemberResourcePolicy
  kind?: ShareableResourceType
  pending?: boolean
  failed?: boolean
  refresh?: () => void
}>({})

export function useResourcePolicy() {
  const context = useContext(ResourcePolicyContext)
  const rule = context.kind && context.policy?.[context.kind]
  return { ...context, rule, canWrite: !context.pending && rule?.write !== 'deny', canExpand: !context.pending && rule?.share !== 'deny' }
}

export function ResourcePolicyNotice({ action }: { action?: 'write' | 'share' }) {
  const { t } = useTranslation()
  const { rule, failed, refresh } = useResourcePolicy()
  const messages = []
  if (action !== 'share' && rule?.write === 'deny') messages.push(t('settings.resources.sharing.writeDenied'))
  if (action !== 'share' && rule?.write === 'approval') messages.push(t('settings.resources.sharing.writeApproval'))
  if (action !== 'write' && rule?.share === 'deny') messages.push(t('settings.resources.sharing.shareDenied'))
  if (action !== 'write' && rule?.share === 'approval') messages.push(t('settings.resources.sharing.shareApproval'))
  if (!messages.length && !failed) return null
  return <div role="status" className="space-y-1 text-sm text-muted-foreground">
    {messages.map(message => <p key={message}>{message}</p>)}
    {failed && <p>{t('settings.resources.sharing.policyUnavailable')} <button type="button" className="underline" onClick={refresh}>{t('settings.resources.sharing.retry')}</button></p>}
  </div>
}
