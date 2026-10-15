/**
 * [INPUT]: 依赖 React 上下文。
 * [OUTPUT]: 导出 ServerLabelsContext 与 useServerLabels：引擎服务名 → 界面上的连接名。
 * [POS]: 工具卡片的展示映射；由设置层按配置视图提供，实体层不直接读设置。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createContext, useContext } from 'react'

/** 引擎服务名（配置视图的 runtimeName）→ 连接名；工具卡片把 mcp__<服务名>__<工具> 显示成「连接名 · 工具」 */
export const ServerLabelsContext = createContext<ReadonlyMap<string, string>>(new Map())

export function useServerLabels(): ReadonlyMap<string, string> {
  return useContext(ServerLabelsContext)
}
