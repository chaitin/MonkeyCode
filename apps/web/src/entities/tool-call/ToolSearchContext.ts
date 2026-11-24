/**
 * [INPUT]: 用户主动选择的工具搜索结果。
 * [OUTPUT]: 向目标执行段、父批次、子代理及详情传递展开和高亮位置，不携带工具全文；每次主动选择只揭示一次并保留展开，换词不收起长记录，用户仍可手动收起。
 * [POS]: 会话容器提供、工具展示消费的上下文，不依赖会话 store。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createContext, useContext, useEffect, useState } from 'react'
import type { ToolSearchSelection } from './tool-search'

export const ToolSearchContext = createContext<ToolSearchSelection | undefined>(undefined)

// 只记住手动展开全文的调用编号，搜索临时揭示和日志内容都不写入会话缓存。
export const ToolRecordReadingContext = createContext<{ fullRecords?: Set<string> } | undefined>(undefined)

export function useToolSearchOpen(manual: boolean, change: (open: boolean) => void, ids: readonly string[]) {
  const selection = useContext(ToolSearchContext)
  const [revealed, setRevealed] = useState<ToolSearchSelection>()
  const target = selection?.target
  const reveal = Boolean(target && ids.some(id => id === target.toolCallId || target.ancestors.includes(id)) && selection !== revealed)
  useEffect(() => {
    if (!reveal) return
    setRevealed(selection)
    change(true)
  }, [reveal, selection, change])
  return [manual || reveal, change] as const
}
