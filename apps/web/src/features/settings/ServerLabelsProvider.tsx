/**
 * [INPUT]: 依赖本地化后的配置视图与工具卡片的服务名上下文。
 * [OUTPUT]: 导出 ServerLabelsProvider：按连接器目录和本机 MCP 提供「引擎服务名 → 连接名」。
 * [POS]: 设置层到工具卡片的展示桥；引擎服务名由运行时派生，界面只显示用户认得的名字。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useMemo, type ReactNode } from 'react'
import { ServerLabelsContext } from '@/entities/tool-call/server-labels'
import { useLocalizedConfig } from './useLocalized'

export function ServerLabelsProvider({ children }: { children: ReactNode }) {
  const config = useLocalizedConfig()
  const labels = useMemo(() => {
    const map = new Map<string, string>()
    for (const server of config?.mcp ?? []) map.set(server.runtimeName ?? server.name, server.name)
    for (const connector of config?.server.connectors ?? []) if (connector.runtimeName) map.set(connector.runtimeName, connector.name)
    return map
  }, [config?.mcp, config?.server.connectors])
  return <ServerLabelsContext.Provider value={labels}>{children}</ServerLabelsContext.Provider>
}
