/**
 * [INPUT]: 已验证文件引用、来源会话、可选代码位置与显式产物列表。
 * [OUTPUT]: 聊天与工作区共享的文件打开契约。
 * [POS]: feature 间只传引用，由页面注入打开动作。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { DeviceFileRef, SessionDeliverable } from '@monkeyai/protocol'
import type { FilePosition } from './markdown/file-reference'

export interface FileOrigin { sessionId: string; cwd: string }
export interface WorkspaceFileOptions {
  label?: string
  fileRef?: DeviceFileRef
  origin?: FileOrigin
  kind?: 'file' | 'directory'
  deliverables?: readonly SessionDeliverable[]
  position?: FilePosition
  mode?: 'content' | 'preview' | 'changes'
}
export type OpenWorkspaceFile = (path: string, options?: WorkspaceFileOptions) => void
