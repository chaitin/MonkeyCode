/**
 * [INPUT]: 依赖 React 状态、账号标识、资源目录与默认启用状态读取函数。
 * [OUTPUT]: 导出 useResourceDefaultOrder，记录本次进入分区时的默认启用排序依据。
 * [POS]: 设置资源列表的排序快照；异步新增资源补录，账号切换或目录清空时重建，不冻结开关或筛选。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'

export function useResourceDefaultOrder<T extends { id: string }>(accountKey: string, entries: readonly T[], enabled: (entry: T) => boolean): ReadonlyMap<string, boolean> {
  const [snapshot, setSnapshot] = useState(() => ({ accountKey, defaults: new Map<string, boolean>() }))
  let defaults = snapshot.accountKey === accountKey ? snapshot.defaults : new Map<string, boolean>()
  const added = entries.filter(entry => !defaults.has(entry.id))
  if (snapshot.accountKey !== accountKey || added.length || !entries.length && defaults.size > 0) {
    defaults = entries.length ? new Map(defaults) : new Map<string, boolean>()
    for (const entry of added) defaults.set(entry.id, enabled(entry))
    setSnapshot({ accountKey, defaults })
  }
  return defaults
}
