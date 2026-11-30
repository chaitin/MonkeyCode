/**
 * [INPUT]: 依赖当前账号、账号代理和丢弃过期响应的查询钩子。
 * [OUTPUT]: 打开、刷新或聚焦资源分区时读取策略，供当前表单和专家包内依赖使用。
 * [POS]: 账号切换时重建分区子树，关闭旧账号的表单与授权草稿。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect, type ReactNode } from 'react'
import { readMemberResourcePolicy } from '@/services/account'
import { useAuth } from '@/entities/account/store'
import { useKnowledgeQuery } from '@/features/settings/useKnowledgeQuery'
import type { ShareableResourceType } from '@monkeyai/protocol'
import { ResourcePolicyContext } from './ResourcePolicy'

export function ResourceSettings({ kind, children }: { kind: ShareableResourceType; children: ReactNode }) {
  const account = useAuth(s => s.account)
  const userId = account?.user.id, serverUrl = account?.server.url
  const load = useCallback(() => userId && serverUrl ? readMemberResourcePolicy({ userId, serverUrl }) : Promise.resolve(null), [userId, serverUrl])
  const { data, loading, error, refresh } = useKnowledgeQuery(load)
  useEffect(() => {
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [refresh])
  return <ResourcePolicyContext.Provider key={JSON.stringify([serverUrl, userId])} value={{ kind, policy: data ?? undefined, pending: loading && data === undefined, failed: Boolean(error), refresh }}>
    {children}
  </ResourcePolicyContext.Provider>
}
