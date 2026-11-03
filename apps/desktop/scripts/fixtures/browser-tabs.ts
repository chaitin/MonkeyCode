/**
 * [INPUT]: 依赖真实 Electron、设备工作台、浏览器宿主、平台适配及临时目录中的页签存储。
 * [OUTPUT]: 验证普通链接、opener 回调、POST 弹窗、自关闭清理与退出后的页签恢复，覆盖现代与旧内核。
 * [POS]: 新页生命周期的原生回归；只使用本机网页和隔离 profile，不连接用户账号。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { app, BrowserWindow } from 'electron'
import type { BrowserState } from '@monkeyai/host-bridge'
import { BrowserHost } from '../../src/main/browser-host'
import { BrowserWorkspaceStore } from '../../src/main/browser/workspace-state'
import { DeviceWorkbench } from '../../src/main/device-workbench'
import { installDesktopPlatform } from '../../src/platform'
import { modernPlatform } from '../../src/platform/modern'

const legacy = process.argv[3] === 'legacy'
app.setPath('userData', process.argv[2])
async function until<T>(read: () => T | undefined): Promise<T> {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    const value = read()
    if (value !== undefined) return value
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw new Error('Browser tab lifecycle timed out')
}

app.whenReady().then(async () => {
  app.dock?.hide()
  assert.equal(process.versions.electron.startsWith('22.'), legacy, 'legacy coverage requires the actual Electron 22 binary')
  installDesktopPlatform(modernPlatform)
  const posts: string[] = []
  const site = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      if (req.method === 'POST') posts.push(Buffer.concat(chunks).toString())
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      res.end(`<!doctype html><title>${req.url}</title><body><input value="Unsaved draft">
        <a id="plain" href="/child" target="_blank">Plain link</a>
        <a id="opener" href="/child" target="_blank" rel="opener">Opener link</a>
        <form action="/child" method="post" target="_blank"><input name="token" value="fixture"></form></body>`)
    })
  })
  await new Promise<void>(resolve => site.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + (site.address() as { port: number }).port
  const window = new BrowserWindow({ show: false, width: 1000, height: 800, webPreferences: { sandbox: true, contextIsolation: true } })
  const owner = new DeviceWorkbench(window, { sandbox: true, contextIsolation: true }, () => {})
  owner.setVisible(true)
  const store = new BrowserWorkspaceStore(account => join(process.argv[2], account))
  const options = { readWorkspace: store.read.bind(store), saveWorkspace: store.write.bind(store) }
  const host = new BrowserHost(options), scope = { accountId: 'review', sessionId: 'review' }
  const states: BrowserState[] = []
  const send = owner.webContents.send.bind(owner.webContents)
  owner.webContents.send = (channel, ...args) => {
    if (channel === 'workspace:browser:state') states.push(args[0] as BrowserState)
    send(channel, ...args)
  }
  try {
    await owner.webContents.loadURL('data:text/html,<title>Isolated tab test</title>')
    host.openTab(owner, scope, base)
    await host.ready(owner, scope)
    const source = host.contents(owner, scope)
    const cases = [
      { name: 'plain link', expression: `document.getElementById('plain').click(); true`, opener: false, popup: false },
      { name: 'script window.open', expression: `window.child = window.open('/child', '_blank'); window.child !== null`, opener: true, popup: false },
      { name: 'rel=opener link', expression: `document.getElementById('opener').click(); true`, opener: true, popup: false },
      { name: 'named login popup', expression: `window.open('/child', 'login', 'width=400,height=300') !== null`, opener: true, popup: true },
      { name: 'POST form', expression: `document.querySelector('form').submit(); true`, opener: undefined, popup: true },
    ]
    for (const test of cases) {
      const tab = !legacy && !test.popup
      if (tab) host.show(owner, scope, { x: 0, y: 0, width: 900, height: 700 })
      else host.hide(owner, scope)
      const before = states.length
      assert.equal(await source.executeJavaScript(test.expression, true), true, test.name)
      const page = await until(() => host.automationPages(scope).find(page => page.contents !== source && !page.contents.isLoading()))
      const child = page.contents, target = { ...scope, tabId: page.tabId }
      assert.equal(BrowserWindow.getAllWindows().length, tab ? 1 : 2, test.name)
      assert.equal(child.session, source.session, test.name + ' keeps the account partition')
      if (test.opener !== undefined) assert.equal(await child.executeJavaScript('!!window.opener'), test.opener, test.name)
      if (test.opener) {
        await child.executeJavaScript(`opener.document.body.dataset.callback = 'done'`)
        assert.equal(await source.executeJavaScript('document.body.dataset.callback'), 'done')
      }
      assert.equal(await source.executeJavaScript('document.querySelector("input").value'), 'Unsaved draft')
      assert.equal(source.getURL(), base + '/')
      if (tab) assert.ok(states.slice(before).some(state => state.tabId === page.tabId && state.activate))
      if (tab) host.show(owner, target, { x: 0, y: 0, width: 900, height: 700 })
      const closed = until(() => child.isDestroyed() ? true : undefined)
      await child.executeJavaScript('setTimeout(() => window.close(), 50); true')
      await closed
      assert.equal(host.automationPages(scope).length, 1, 'closed pages leave automation discovery')
      assert.ok(!store.read(scope)?.tabs.some(entry => entry.id === page.tabId), 'closed pages cannot be restored after restart')
      if (tab) assert.equal(states.slice(before).filter(state => state.tabId === page.tabId && state.closed).length, 1)
      host.close(owner, target)
      assert.equal(host.restore(owner, scope).tabs.length, 1)
    }
    assert.deepEqual(posts, ['token=fixture'], 'POST must retain its body and execute only once')
    host.release()
    host.release()
    const restarted = new BrowserHost(options)
    try {
      assert.deepEqual(restarted.restore(owner, scope).tabs.map(tab => tab.tabId), ['main'])
      await restarted.ready(owner, scope)
      restarted.show(owner, scope, { x: 0, y: 0, width: 900, height: 700 })
      const saved = store.read(scope), before = states.length
      owner.once('closed', () => restarted.release(undefined, undefined, owner.id))
      window.destroy()
      assert.deepEqual(store.read(scope), saved, 'closing the host must retain tabs for the next launch')
      assert.equal(states.slice(before).filter(state => state.closed).length, 0, 'host shutdown is not a page closure')
    }
    finally { restarted.release() }
    console.log(`Electron ${process.versions.electron} 页签生命周期通过：链接、opener、登录、POST、自关闭、重复回收与恢复`)
  } finally {
    host.release()
    owner.dispose()
    if (!window.isDestroyed()) window.destroy()
    site.close()
  }
}).then(() => app.exit(0)).catch(error => { console.error(error); app.exit(1) })
