/**
 * [INPUT]: 首页捕获的原始输入、附件、目标输入标记、返回地址与创建进度。
 * [OUTPUT]: 内存中的创建交接；临时标识不发送给运行时，按真实会话标识同步识别交接，供初次显示与历史读取使用；真实会话页挂载后回收交接，账号重置时清空；保留创建时间供日期分隔对齐，以及权限与模型名称供禁用输入框回显。
 * [POS]: 首页与创建页之间的内存状态。保留原始错误供创建页签收失败回执，并记录账号通知是否已展示。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { create } from 'zustand'
import type { FileAttachment } from '@monkeyai/host-bridge'

interface Creation {
  createdAt: number
  text: string
  goal?: boolean
  attachments: FileAttachment[]
  returnTo: string
  mode?: string
  modelName?: string
  sessionId?: string
  error?: Error | string
  accountErrorReported?: boolean
}

export const useSessionCreations = create<{ entries: Record<string, Creation> }>(() => ({ entries: {} }))

export function beginSessionCreation(input: Omit<Creation, 'createdAt'>): string {
  const id = crypto.randomUUID()
  useSessionCreations.setState(state => ({ entries: { ...state.entries, [id]: { ...input, createdAt: Date.now() } } }))
  return id
}

export function updateSessionCreation(id: string, update: Partial<Creation>): void {
  useSessionCreations.setState(state => state.entries[id]
    ? { entries: { ...state.entries, [id]: { ...state.entries[id], ...update } } }
    : state)
}

export function hasSessionCreation(sessionId: string): boolean {
  return Object.values(useSessionCreations.getState().entries).some(entry => entry.sessionId === sessionId)
}

/** 导航 Promise 完成时旧页面仍可能渲染；只在目标会话页已挂载后回收交接。 */
export function finishSessionCreation(sessionId: string): void {
  useSessionCreations.setState(state => {
    const ids = Object.keys(state.entries).filter(id => state.entries[id].sessionId === sessionId)
    if (!ids.length) return state
    const entries = { ...state.entries }
    for (const id of ids) delete entries[id]
    return { entries }
  })
}

export function forgetSessionCreation(id: string): void {
  useSessionCreations.setState(state => {
    const entries = { ...state.entries }
    delete entries[id]
    return { entries }
  })
}
