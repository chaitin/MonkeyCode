/**
 * [INPUT]: 依赖真实 Electron、临时账号目录及父进程本机网页，分两次进程运行。
 * [OUTPUT]: 验证退出后恢复页签、登录与网站草稿，恢复不重放提交或激活窗口。
 * [POS]: 内置浏览器跨进程恢复夹具；不读取用户配置或连接外部网站。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { app, BrowserWindow } from 'electron'
import { BrowserHost } from '../../src/main/browser-host'
import { BrowserWorkspaceStore } from '../../src/main/browser/workspace-state'
import { EmbeddedBrowser } from '../../src/main/browser/embedded'
import { bindEmbeddedBrowser } from '../../src/main/browser/research'
import { installDesktopPlatform } from '../../src/platform'
import { modernPlatform } from '../../src/platform/modern'

const [profile, phase, base] = process.argv.slice(2)
app.setPath('userData', profile)
app.whenReady().then(async () => {
  app.dock?.hide()
  installDesktopPlatform(modernPlatform)
  const store = new BrowserWorkspaceStore(account => join(profile, 'accounts', account))
  const host = new BrowserHost({ readWorkspace: scope => store.read(scope), saveWorkspace: (scope, value) => store.write(scope, value), removeWorkspace: scope => store.remove(scope) })
  bindEmbeddedBrowser(host)
  const owner = new BrowserWindow({ show: false, width: 900, height: 700, webPreferences: { sandbox: true } })
  const scope = { accountId: 'restart-account', sessionId: 'restart-session' }
  const other = { ...scope, tabId: 'second' }
  const bounds = { x: 0, y: 0, width: 800, height: 600 }
  try {
    await owner.loadURL('data:text/html,<input autofocus>')
    if (phase === 'save') {
      host.navigate(owner, scope, base + '/first', 42)
      host.navigate(owner, other, base + '/second')
      await host.ready(owner, scope)
      host.show(owner, scope, bounds)
      const first = host.contents(owner, scope)
      await first.session.cookies.set({ url: base, name: 'login', value: 'fixture', expirationDate: Date.now() / 1000 + 3600 })
      await first.executeJavaScript('localStorage.setItem("draft", "saved draft"); fetch("/effect", {method:"POST"}).then(r=>r.text())')
      host.show(owner, other, bounds)
      host.hide(owner, other)
      await first.session.cookies.flushStore()
    } else {
      assert.equal(host.has(owner, scope), false)
      const embedded = new EmbeddedBrowser()
      const tabs = await embedded.list(scope)
      assert.equal(tabs.length, 2, 'automation discovers saved pages without opening the browser panel')
      assert.ok(tabs.every(tab => !tab.active))
      const restored = host.restore(owner, scope)
      assert.equal(restored.activeTabId, 'second')
      assert.deepEqual(restored.tabs.map(tab => tab.url), [base + '/first', base + '/second'])
      assert.deepEqual(restored.tabs[0].navigation, { id: 42, url: base + '/first' })
      const first = host.contents(owner, scope)
      assert.equal(await first.executeJavaScript('localStorage.getItem("draft")'), 'saved draft')
      assert.equal(await first.executeJavaScript('document.cookie'), 'login=fixture')
      assert.equal((await embedded.list({ ...scope, sessionId: 'unrelated-session' })).length, 0)
      const children = owner.contentView.children.length
      assert.equal(children, 0, 'restoring pages never mounts native views')
      assert.equal(owner.isVisible(), false)
      const grant = { id: 'restart-grant', tabId: first.id, revision: 1, expiresAt: 0 }
      await embedded.request(scope, { kind: 'grant', grant })
      const result = await embedded.request(scope, { kind: 'execute', operationId: 'read-restored', grantId: grant.id, revision: 1, tool: 'browser_evaluate', args: { expression: 'localStorage.getItem("draft")' }, deadline: Date.now() + 15000 })
      assert.equal((result.data as { value: string }).value, 'saved draft')
      await embedded.request(scope, { kind: 'revoke', grantId: grant.id })
      host.close(owner, other)
      assert.equal(store.read(scope)?.tabs.length, 1)
    }
    console.log('浏览器跨进程夹具通过：' + phase)
  } finally { host.release(); owner.destroy() }
}).then(() => app.exit(0)).catch(error => { console.error(error); app.exit(1) })
