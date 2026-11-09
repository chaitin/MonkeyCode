/**
 * [INPUT]: 依赖 ACP 目录分页、Git 改动、对话文件记录版本与共享工作区搜索。
 * [OUTPUT]: 缓存目录，在文件记录变化或面板恢复时刷新；取消过期搜索，隔离迟到回复，错误保留已有内容。
 * [POS]: FilesWorkspace 的读取层；实例由账号、来源会话和目录隔离，不存文件选择。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { WorkspaceChanges, WorkspaceDirectory, WorkspaceSearchResult } from '@monkeyai/protocol'
import { connect } from '@/services/acp'
import { searchWorkspaceFiles } from '@/entities/workspace-search/search'

export interface DirectoryState { data?: WorkspaceDirectory; loading?: boolean; error?: boolean }

export function useWorkspaceFiles(sessionId: string, active: boolean, query: string, filesRevision = '') {
  const [directories, setDirectories] = useState<Record<string, DirectoryState>>({})
  const directoryRef = useRef(directories)
  const generation = useRef(0)
  const pending = useRef(new Set<string>())
  const [changes, setChanges] = useState<WorkspaceChanges | null>(null)
  const [changesLoading, setChangesLoading] = useState(false)
  const [changesError, setChangesError] = useState(false)
  const [search, setSearch] = useState<{ query: string; data?: WorkspaceSearchResult; error?: boolean }>({ query: '' })
  const update = useCallback((path: string, state: DirectoryState) => {
    directoryRef.current = { ...directoryRef.current, [path]: state }
    setDirectories(directoryRef.current)
  }, [])
  const load = useCallback(async (path: string, offset = 0) => {
    if (!active || pending.current.has(path)) return
    const version = generation.current
    pending.current.add(path)
    update(path, { data: directoryRef.current[path]?.data, loading: true })
    try {
      const agent = await connect()
      if (version !== generation.current) return
      const next = await agent.request<WorkspaceDirectory>('_monkeyai/workspace/list', { sessionId, path, offset })
      if (version !== generation.current) return
      const previous = directoryRef.current[path]?.data
      // 分页重试、目录变动可能返回重叠条目；按名称合并，导航仍以请求目录为准。
      const entries = offset && previous ? [...new Map([...previous.entries, ...next.entries].map(entry => [entry.name, entry])).values()] : next.entries
      update(path, { data: { ...next, entries } })
    } catch {
      if (version === generation.current) update(path, { data: directoryRef.current[path]?.data, error: true })
    } finally {
      if (version === generation.current) pending.current.delete(path)
    }
  }, [active, sessionId, update])
  const refreshChanges = useCallback(async () => {
    if (!active) return
    const version = generation.current
    setChangesLoading(true)
    setChangesError(false)
    try {
      const agent = await connect()
      if (version !== generation.current) return
      const next = await agent.request<WorkspaceChanges>('_monkeyai/workspace/changes', { sessionId })
      if (version === generation.current) setChanges(next)
    } catch {
      if (version === generation.current) setChangesError(true)
    } finally {
      if (version === generation.current) setChangesLoading(false)
    }
  }, [active, sessionId])
  useEffect(() => {
    if (active) {
      for (const [path, value] of Object.entries(directoryRef.current)) if (value.loading) update(path, { data: value.data })
      for (const path of Object.keys(directoryRef.current)) void load(path)
      void refreshChanges()
    }
    return () => { generation.current++; pending.current.clear() }
  }, [active, filesRevision, load, refreshChanges, update])
  const [searchRevision, setSearchRevision] = useState(0)
  useEffect(() => {
    if (!active || !query) return
    const controller = new AbortController()
    setSearch({ query })
    const timer = setTimeout(() => {
      void searchWorkspaceFiles({ sessionId }, query, controller.signal).then(data => {
        if (!controller.signal.aborted) setSearch({ query, data })
      }).catch(() => {
        if (!controller.signal.aborted) setSearch({ query, error: true })
      })
    }, 180)
    return () => { clearTimeout(timer); controller.abort() }
  }, [active, sessionId, query, searchRevision, filesRevision])
  const refresh = () => {
    void refreshChanges()
    const paths = Object.keys(directoryRef.current)
    for (const path of paths.length ? paths : ['']) void load(path)
    setSearchRevision(value => value + 1)
  }
  return { directories, load, changes, changesLoading, changesError, search, refresh }
}
