/** 关闭页签是窗口级偏好：刷新保留，其他窗口、账号和设备独立。 */
import { useLayoutEffect, useMemo, useRef } from 'react'
import { useLocation, useMatch } from 'react-router'
import { createStore, useStore } from 'zustand'
import { useAuth } from '@/entities/account/store'
import { windowTarget } from '@/services/host'

function closedTabStore(key: string) {
  let initial = new Set<string>()
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(key) ?? '[]')
    if (Array.isArray(saved)) initial = new Set(saved.filter((id): id is string => typeof id === 'string'))
  } catch { /* 存储不可用或数据损坏时仍可在本次页面内关闭页签。 */ }
  const store = createStore<ReadonlySet<string>>(() => initial)
  const update = (id: string, closed: boolean) => {
    const prev = store.getState()
    if (prev.has(id) === closed) return
    const next = new Set(prev)
    if (closed) next.add(id)
    else next.delete(id)
    try {
      if (next.size) sessionStorage.setItem(key, JSON.stringify([...next]))
      else sessionStorage.removeItem(key)
    } catch { /* 与读取一样退回内存。 */ }
    store.setState(next, true)
  }
  return { store, close: (id: string) => update(id, true), reopen: (id: string) => update(id, false) }
}

export function useClosedTaskTabs() {
  const account = useAuth(s => s.account)
  const target = windowTarget()
  const key = 'workbench.closed-task-tabs.v1:' + JSON.stringify([account?.server.url, account?.id, target?.serverId, target?.machineId])
  const record = useMemo(() => closedTabStore(key), [key])
  const closedTabs = useStore(record.store)
  const location = useLocation()
  const sessionId = useMatch('/sessions/:id')?.params.id
  const previous = useRef({ key, location })
  useLayoutEffect(() => {
    const prev = previous.current
    previous.current = { key, location }
    // 首次装载/刷新即使恢复到旧对话也不是打开动作；数据推送同样不改变路由。
    if (!sessionId || prev.key !== key || prev.location.key === location.key) return
    if (prev.location.pathname !== location.pathname || location.state?.reopenTaskTab === sessionId) record.reopen(sessionId)
  }, [key, record, location, sessionId])
  return { closedTabs, closeTab: record.close }
}
