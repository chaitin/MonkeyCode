/**
 * [INPUT]: 依赖当前账号、账号代理和隔离过期响应的查询钩子。
 * [OUTPUT]: 提供当前分区的成员策略、分页作者清单与按资源查询的分享快照。
 * [POS]: 账号切换时重建分区子树，关闭旧账号的表单与授权草稿。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect, useMemo, type ReactNode } from 'react'
import { ResourceReviewContext } from './ResourceReviews'
import { readResourceInventory, resourceShareState } from '@monkeyai/protocol/resource-reviews'
import { readMemberResourcePolicy, readResourceReview } from '@/services/account'
import { useAuth } from '@/entities/account/store'
import { useKnowledgeQuery } from '@/features/settings/useKnowledgeQuery'
import type { ShareableResourceType } from '@monkeyai/protocol'
import { ResourcePolicyContext } from './ResourcePolicy'

export function ResourceSettings({ kind, children }: { kind: ShareableResourceType; children: ReactNode }) {
  const account = useAuth(s => s.account)
  const userId = account?.user.id, serverUrl = account?.server.url
  const load = useCallback(() => userId && serverUrl ? readMemberResourcePolicy({ userId, serverUrl }) : Promise.resolve(null), [userId, serverUrl])
  const { data, loading, error, refresh: refreshPolicy } = useKnowledgeQuery(load)
  const loadInventory = useCallback((signal: AbortSignal) => userId && serverUrl
    ? readResourceInventory(page => readResourceReview('_monkeyai/resources/mine', { serverUrl, userId, kind, page }), signal)
    : Promise.resolve([]), [serverUrl, userId, kind])
  const readShares = useCallback(async (kind: ShareableResourceType, id: string, unpublished: boolean) => {
    if (!userId || !serverUrl) return null
    const value = await readResourceReview('_monkeyai/resources/share-history', { serverUrl, userId, kind, id })
    return resourceShareState(value, userId, kind, id, unpublished)
  }, [serverUrl, userId])
  const inventory = useKnowledgeQuery(loadInventory)
  const byId = useMemo(() => new Map(inventory.data?.map(row => [row.id, row])), [inventory.data])
  const refreshInventory = inventory.refresh
  const refresh = useCallback(() => { refreshPolicy(); refreshInventory() }, [refreshPolicy, refreshInventory])
  useEffect(() => {
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [refresh])
  return <ResourcePolicyContext.Provider key={JSON.stringify([serverUrl, userId])} value={{ kind, policy: data ?? undefined, pending: loading && data === undefined, failed: Boolean(error), refresh }}>
    <ResourceReviewContext.Provider value={{ inventory: byId, readShares, error: inventory.error, refresh: refreshInventory }}>{children}</ResourceReviewContext.Provider>
  </ResourcePolicyContext.Provider>
}
