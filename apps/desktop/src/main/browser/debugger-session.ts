/**
 * [INPUT]: 依赖 Electron 单连接 debugger 和 protocol 浏览器错误。
 * [OUTPUT]: 引用计数调试租约，协调人工批注与整次自动化操作，拒绝抢占开发者工具。
 * [POS]: 内置浏览器调试连接唯一的 attach/detach 边界。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { WebContents } from 'electron'
import { BrowserControlError } from '@monkeyai/protocol/browser'
type Connection = { users: number; inspecting: boolean; running: number }
const connections = new WeakMap<WebContents, Connection>()
export function browserDebugger(contents: WebContents, inspect = false): () => void {
  let connection = connections.get(contents)
  if (!connection) {
    if (contents.debugger.isAttached()) throw new BrowserControlError('tab_in_use')
    contents.debugger.attach('1.3')
    connections.set(contents, connection = { users: 0, inspecting: false, running: 0 })
  }
  if (inspect && (connection.inspecting || connection.running)) throw new BrowserControlError('tab_in_use')
  if (!inspect && connection.inspecting) throw new BrowserControlError('tab_in_use')
  connection.users++
  if (inspect) connection.inspecting = true
  let released = false
  return () => {
    if (released) return
    released = true
    if (inspect) connection.inspecting = false
    if (--connection.users > 0) return
    connections.delete(contents)
    if (!contents.isDestroyed() && contents.debugger.isAttached()) contents.debugger.detach()
  }
}
export async function browserAutomation<T>(contents: WebContents, action: () => Promise<T>): Promise<T> {
  const connection = connections.get(contents)
  if (!connection || connection.inspecting) throw new BrowserControlError('tab_in_use')
  connection.running++
  try { return await action() } finally { connection.running-- }
}
