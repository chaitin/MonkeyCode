/**
 * [INPUT]: 依赖 Electron 原生保存对话框、可信窗口校验与 Node 文件写入。
 * [OUTPUT]: 保存二进制或工作区已有 PPTX 的原样副本，等待选址与写入，不重新导出或校验排版。
 * [POS]: 桌面原生文件保存边界；不经 Chromium 下载队列，也不接受渲染进程指定落盘路径。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { app, dialog, type IpcMainInvokeEvent } from 'electron'
import { readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, relative, sep } from 'node:path'
import { ErrorCode } from '@monkeyai/protocol'
import { trustedWindow } from './ipc'

export async function saveSlideDeck(event: IpcMainInvokeEvent, cwdInput: string, name: string): Promise<{ saved: boolean; path?: string }> {
  trustedWindow(event)
  const cwd = await realpath(cwdInput)
  let source: string
  try { source = await realpath(join(cwd, 'presentation.pptx')) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(ErrorCode.fileUnavailable)
    throw error
  }
  const rel = relative(cwd, source)
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error(ErrorCode.invalidPath)
  if (!(await stat(source)).isFile()) throw new Error(ErrorCode.fileUnavailable)
  // 在选择保存位置前取得现有文件快照，不因报告、HTML 或字体变化重新生成。
  return saveFile(event, await readFile(source), name)
}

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
