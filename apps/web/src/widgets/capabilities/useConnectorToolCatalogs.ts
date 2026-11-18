/**
 * [INPUT]: 依赖连接器的查询标识、当前面板视图和设置仓库的 getConnectorTools。
 * [OUTPUT]: 为当前菜单补齐工具选择项，区分待查看、加载中、读取失败与已知数量，支持单项重试。
 * [POS]: composer 连接器菜单的工具读取层。结果按连接器与凭证版本复用，随菜单卸载释放。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState } from 'react'
import type { MCPTool } from '@monkeyai/protocol'
import { useSettings } from '@/features/settings/store'
import { errorMessage } from '@/shared/errors'
import type { ToolConnection } from './capability-choices'

type CatalogResult = { tools: MCPTool[]; error?: never } | { error: string; tools?: never }
const MAX_CONCURRENT_READS = 4
const needsCatalog = (item: ToolConnection, detailId: string | undefined, searching: boolean) =>
  item.id === detailId || item.selected || searching

export function useConnectorToolCatalogs(connections: ToolConnection[], detailId: string | undefined, searching: boolean) {
  const read = useSettings(s => s.getConnectorTools)
  const [results, setResults] = useState<Record<string, CatalogResult>>({})
  const pending = useRef(new Set<string>())
  useEffect(() => {
    const detail = connections.find(item => item.id === detailId)
    for (const item of detail ? [detail, ...connections] : connections) {
      const lookup = item.lookup
      if (pending.current.size >= MAX_CONCURRENT_READS) break
      if (!lookup || !needsCatalog(item, detailId, searching) || results[lookup.key] || pending.current.has(lookup.key)) continue
      pending.current.add(lookup.key)
      const finish = (result: CatalogResult) => {
        pending.current.delete(lookup.key)
        setResults(previous => ({ ...previous, [lookup.key]: result }))
      }
      void read(lookup.connectorId, lookup.credentialId).then(tools => finish({ tools }), error => finish({ error: errorMessage(error) }))
    }
  }, [connections, detailId, searching, results, read])

  const rows = connections.map(item => {
    const result = item.lookup && results[item.lookup.key]
    const status = item.lookup && !result ? (needsCatalog(item, detailId, searching) ? 'loading' : 'unloaded') : 'settled'
    return { ...item, tools: item.lookup && result?.tools ? item.lookup.project(result.tools) : item.tools,
      catalogStatus: status, catalogError: result?.error }
  })
  const retry = (key: string) => setResults(previous => {
    const next = { ...previous }
    delete next[key]
    return next
  })
  return { rows, retry }
}
