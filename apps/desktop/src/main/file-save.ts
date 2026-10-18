/**
 * [INPUT]: 依赖 Electron 原生保存对话框、可信窗口校验与 Node 文件写入。
 * [OUTPUT]: 将渲染进程导出的二进制文件保存到用户选择的位置，等待写入完成。
 * [POS]: 桌面原生文件保存边界；不经 Chromium 下载队列，也不接受渲染进程指定落盘路径。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { app, dialog, type IpcMainInvokeEvent } from 'electron'
import { writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { ErrorCode } from '@monkeyai/protocol'
import { trustedWindow } from './ipc'

export async function saveFile(event: IpcMainInvokeEvent, data: unknown, name: unknown): Promise<{ saved: boolean; path?: string }> {
  const owner = trustedWindow(event)
  if (!(data instanceof Uint8Array) || !data.byteLength || typeof name !== 'string' || !name.trim() || name.length > 255) throw new Error(ErrorCode.invalidPath)
  const suggested = basename(name.trim()).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
  if (suggested === '.' || suggested === '..') throw new Error(ErrorCode.invalidPath)
  const extension = extname(suggested).slice(1)
  const result = await dialog.showSaveDialog(owner, {
    defaultPath: join(app.getPath('downloads'), suggested),
    ...(extension ? { filters: [{ name: extension.toUpperCase(), extensions: [extension] }] } : {}),
  })
  if (result.canceled || !result.filePath) return { saved: false }
  await writeFile(result.filePath, data)
  return { saved: true, path: result.filePath }
}
