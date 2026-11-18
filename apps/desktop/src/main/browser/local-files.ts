/**
 * [INPUT]: 依赖会话工作目录、文件真实路径与 Electron 文件请求。
 * [OUTPUT]: 为内置浏览器的文档和全部子资源安装逐请求文件边界。
 * [POS]: 仅允许当前会话工作目录及 /tmp（Windows 为系统临时目录）的普通文件；未知页面和越界链接一律拒绝。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { realpath, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Session } from 'electron'
import { BrowserControlError, browserOrigin, type BrowserScope } from '@monkeyai/protocol/browser'

function inside(root: string, file: string): boolean {
  const path = relative(root, file)
  return path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path)
}

export async function browserLocalFile(url: string, workspace: string): Promise<string> {
  browserOrigin(url, true)
  const parsed = new URL(url)
  if (parsed.protocol !== 'file:') throw new BrowserControlError('invalid_browser_url')
  const file = await realpath(fileURLToPath(parsed))
  const roots = await Promise.all([workspace, process.platform === 'win32' ? tmpdir() : '/tmp'].map(async root => {
    if (!root || !isAbsolute(root)) return ''
    try { return await realpath(root) } catch { return '' }
  }))
  if (!roots.some(root => root && inside(root, file)) || !(await stat(file)).isFile()) throw new BrowserControlError('invalid_browser_url')
  return file
}

export function installBrowserLocalFiles(isolated: Session, scopeFor: (contentsId: number) => BrowserScope | undefined, workspaceFor: (scope: BrowserScope) => Promise<string>): void {
  isolated.webRequest.onBeforeRequest({ urls: ['file:///*'] }, (details, respond) => {
    const contentsId = details.webContentsId ?? -1
    const scope = scopeFor(contentsId)
    if (!scope) { respond({ cancel: true }); return }
    void workspaceFor(scope).then(workspace => browserLocalFile(details.url, workspace)).then(() => {
      const current = scopeFor(contentsId)
      respond({ cancel: !current || current.accountId !== scope.accountId || current.sessionId !== scope.sessionId })
    }, () => respond({ cancel: true }))
  })
}
