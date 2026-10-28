/**
 * [INPUT]: 依赖账号目录、浏览器页签状态与原子文件替换。
 * [OUTPUT]: 按账号和会话保存、读取及删除可重建的内置页签。
 * [POS]: 只保存网址和界面选择，不保存页面授权、元素引用或未提交表单。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { browserUrl, type WorkspaceScope } from '@monkeyai/host-bridge'
import type { SavedBrowserWorkspace } from '../browser-host'

export class BrowserWorkspaceStore {
  private readonly deleted = new Set<string>()
  constructor(private readonly profile: (accountId: string) => string) {}
  private file(scope: WorkspaceScope): string {
    if (!/^[\w-]{1,128}$/.test(scope.accountId) || !/^[\w-]{1,128}$/.test(scope.sessionId)) throw new Error('invalid_browser_scope')
    return join(this.profile(scope.accountId), 'browser', 'sessions', scope.sessionId, 'pages.json')
  }
  read(scope: WorkspaceScope): SavedBrowserWorkspace | undefined {
    try {
      const file = this.file(scope)
      if (this.deleted.has(file)) return undefined
      const saved = JSON.parse(readFileSync(file, 'utf8')) as SavedBrowserWorkspace
      if (!Array.isArray(saved.tabs)) return undefined
      const ids = new Set<string>()
      const tabs = saved.tabs.filter(tab => {
        if (!tab || typeof tab.id !== 'string' || !/^[\w-]{1,64}$/.test(tab.id) || ids.has(tab.id) || typeof tab.url !== 'string') return false
        try { browserUrl(tab.url) } catch { return false }
        ids.add(tab.id)
        return true
      }).map(tab => ({ id: tab.id, url: tab.url, title: typeof tab.title === 'string' ? tab.title : '', userOpened: tab.userOpened === true,
        ...(tab.navigation && Number.isSafeInteger(tab.navigation.id) && typeof tab.navigation.url === 'string' ? { navigation: tab.navigation } : {}) }))
      return { tabs, activeTabId: ids.has(saved.activeTabId) ? saved.activeTabId : 'main' }
    } catch { return undefined }
  }
  write(scope: WorkspaceScope, saved: SavedBrowserWorkspace): void {
    const file = this.file(scope), temp = file + '.tmp'
    if (this.deleted.has(file)) return // 删除会话后，迟到的导航回调不能重新落盘。
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    try { writeFileSync(temp, JSON.stringify(saved), { mode: 0o600 }); renameSync(temp, file) }
    finally { rmSync(temp, { force: true }) }
  }
  remove(scope: WorkspaceScope): void {
    const file = this.file(scope)
    this.deleted.add(file)
    rmSync(file, { force: true })
  }
}
