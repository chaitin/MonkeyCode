/**
 * [INPUT]: 依赖真实 Electron、内置浏览器宿主与页面自动化适配器，所有网页来自临时本机服务器。
 * [OUTPUT]: 验证网页链接进入标签栏及 opener 通信、后台发现、密码填写、跨 frame 引用、原生登录弹窗与关闭、截图、登录态下载、进度、取消及暂停撤权。
 * [POS]: 内置浏览器端到端夹具；不连接用户账号或外部网站。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdirSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow } from 'electron'
import { BrowserHost } from '../../src/main/browser-host'
import { bindEmbeddedBrowser } from '../../src/main/browser/research'
import { EmbeddedBrowser } from '../../src/main/browser/embedded'
import { installDesktopPlatform } from '../../src/platform'
import { modernPlatform } from '../../src/platform/modern'
import type { BrowserDownload, BrowserSnapshot, BrowserToolArguments, BrowserToolName } from '@monkeyai/protocol/browser'

app.setPath('userData', process.argv[2])
app.whenReady().then(async () => {
  app.dock?.hide()
  assert.equal(process.versions.electron.startsWith('22.'), process.argv[3] === 'legacy')
  installDesktopPlatform(modernPlatform)
  const site = createServer((req, res) => {
    if (req.url?.startsWith('/download')) {
      if (!req.headers.cookie?.includes('download-login=allowed')) { res.writeHead(403); res.end('Login required'); return }
      if (req.url === '/download-redirect') { res.writeHead(302, { Location: '/download-file' }); res.end(); return }
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="server.bin"', 'Content-Length': req.url === '/download-file' ? 16 : 1024 * 1024 })
      res.write('download-fixture')
      if (req.url === '/download-file') res.end()
      return
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    if (req.url === '/frame') { res.end('<button onclick="this.textContent=\'Frame done\'">Frame action</button>'); return }
    if (req.url === '/next') { res.end('<h1>Next page</h1>'); return }
    if (req.url === '/popup') { res.end('<title>Login popup</title><button onclick="opener.document.body.dataset.login=\'done\'">Complete login</button>'); return }
    res.end(`<!doctype html><title>Built-in automation</title><h1>Current user page</h1>
      <label>Message <input aria-label="Message"></label>
      <input type="password" aria-label="Password" value="secret-not-for-agent">
      <button onclick="document.querySelector('output').textContent=document.querySelector('input').value">Apply</button>
      <button onclick="confirm('Confirm test action')">Dialog action</button>
      <button onclick="window.open('/popup','login','width=400,height=300')">Open login</button>
      <output>Not applied</output><div style="cursor:pointer" onclick="this.textContent='Custom done'">Custom action</div>
      <button aria-label="Insert image" onclick="document.body.dataset.inserted=(Number(document.body.dataset.inserted||0)+1)"><svg width="14" height="14"><circle cx="7" cy="7" r="6"/></svg></button>
      <div style="position:relative;display:inline-block"><button aria-label="Covered action" onclick="document.body.dataset.covered='yes'">Covered</button><div style="position:absolute;inset:-6px;background:#fff8;z-index:5"></div></div>
      <iframe src="/frame"></iframe><a href="/next">Next</a>
      <a id="new-tab" href="/next" target="_blank">New tab</a>
      <a id="opener-tab" href="/popup" target="_blank" rel="opener">Tab with opener</a>
      <div style="height:2500px">Scroll space</div><p>Bottom text</p>`)
  })
  site.listen(0, '127.0.0.1')
  await once(site, 'listening')
  const url = `http://127.0.0.1:${(site.address() as { port: number }).port}`
  const owner = new BrowserWindow({ show: false, width: 1000, height: 800, webPreferences: { sandbox: true, contextIsolation: true } })
  const downloadsDir = join(process.argv[2], 'downloads')
  mkdirSync(downloadsDir, { recursive: true })
  const host = new BrowserHost({ downloadsDir: () => downloadsDir, notify() {}, reveal() {} })
  bindEmbeddedBrowser(host)
  const embedded = new EmbeddedBrowser()
  const scope = { accountId: 'test-account', sessionId: 'test-session' }
  try {
    await owner.loadURL('data:text/html,<input placeholder="Host chat">')
    host.navigate(owner, scope, url, 1)
    const contents = host.contents(owner, scope)
    if (contents.isLoading()) await once(contents, 'did-finish-load')
    assert.equal((await embedded.list(scope)).length, 1)
    assert.equal((await embedded.list(scope))[0].active, false)
    // 普通链接创建原生页签，不新建窗口；Chromium 的 opener 与来源策略仍有效。
    await contents.executeJavaScript('document.querySelector("input").value = "Unsaved draft"')
    for (const id of ['new-tab', 'opener-tab']) {
      const windows = BrowserWindow.getAllWindows().length
      await contents.executeJavaScript(`document.getElementById('${id}').click()`, true)
      const pages = host.restore(owner, scope).tabs.filter(page => page.tabId !== 'main')
      assert.equal(pages.length, 1)
      const target = { ...scope, tabId: pages[0].tabId }
      const child = host.contents(owner, target)
      if (child.isLoading()) await once(child, 'did-finish-load')
      assert.equal(BrowserWindow.getAllWindows().length, windows)
      assert.equal(child.session, contents.session)
      assert.equal(await child.executeJavaScript('!!window.opener'), id === 'opener-tab')
      if (id === 'opener-tab') {
        await child.executeJavaScript('document.querySelector("button").click()')
        assert.equal(await contents.executeJavaScript('document.body.dataset.login'), 'done')
      }
      assert.equal(contents.getURL(), url + '/')
      assert.equal(await contents.executeJavaScript('document.querySelector("input").value'), 'Unsaved draft')
      host.close(owner, target)
    }
    const viewport = await contents.executeJavaScript('[innerWidth, innerHeight]') as number[]
    assert.ok(viewport.every(size => size > 0), 'background pages need a usable viewport before the user ever opens the panel')
    host.show(owner, scope, { x: 0, y: 0, width: 900, height: 700 })
    const [tab] = await embedded.list(scope)
    assert.ok(tab)
    assert.equal(tab.active, true)
    assert.deepEqual(await embedded.list({ ...scope, sessionId: 'other-session' }), [])
    let phase = 'grant'
    const focusEvents: string[] = []
    owner.on('focus', () => focusEvents.push(phase + ':visible=' + owner.isVisible()))
    const initialWindowFocus = owner.isFocused()
    const backgroundThrottling = contents.getBackgroundThrottling()
    const grant = { id: 'test-grant', tabId: tab.tabId, revision: 1, expiresAt: Date.now() + 60_000 }
    const initialized = await embedded.request(scope, { kind: 'grant', grant })
    assert.equal(initialized.page?.url, url + '/')
    let seq = 0
    const sendCommand = contents.debugger.sendCommand.bind(contents.debugger)
    contents.debugger.sendCommand = async (...args) => {
      try { return await sendCommand(...args) }
      catch (error) { console.error('CDP command failed:', args[0], error); throw error }
    }
    const call = async (tool: BrowserToolName, args: BrowserToolArguments = {}) => {
      phase = tool
      try { return await embedded.request(scope, { kind: 'execute', operationId: 'call-' + ++seq, grantId: grant.id, revision: grant.revision, tool, args, deadline: Date.now() + 15_000, expiresAt: Date.now() + 60_000 }) }
      catch (error) { if ((error as Error).message !== 'stale_ref' && (error as Error).message !== 'paused') console.error('Browser tool failed:', tool); throw error }
    }
    const snapshot = async () => (await call('browser_snapshot')).data as BrowserSnapshot
    let snap = await snapshot()
    assert.ok(snap.nodes.some(node => node.name === 'Current user page'))
    assert.ok(!JSON.stringify(snap).includes('secret-not-for-agent'))
    await assert.rejects(call('browser_evaluate', { expression: 'document.body.dataset.beforeError = \"kept\"; notDefined' }), error => (error as { code?: string; uncertain?: boolean }).code === 'page_script_failed' && !(error as { uncertain?: boolean }).uncertain)
    assert.equal(await contents.executeJavaScript('document.body.dataset.beforeError'), 'kept')
    // 真实头条会话里的原表达式：SVG 的 className 是 SVGAnimatedString，必抛 TypeError。
    await assert.rejects(call('browser_evaluate', { expression: '(() => { const b=document.querySelector(\'[aria-label="Insert image"]\'); const el=b.querySelector("svg"); return el.className.slice(0,30); })()' }), error => (error as { code?: string }).code === 'page_script_failed')
    await assert.rejects(call('browser_evaluate', { expression: '(() => { const p=null; const r=document.createRange(); r.selectNodeContents(p); return 1; })()' }), error => (error as { code?: string }).code === 'page_script_failed')
    snap = await snapshot()
    const insert = snap.nodes.find(node => node.name === 'Insert image' && node.ref)!
    assert.ok(insert?.ref, 'a toolbar button whose visible child is an SVG still needs a usable reference')
    await call('browser_click', { snapshotId: snap.snapshotId, ref: insert.ref })
    assert.equal(await contents.executeJavaScript('document.body.dataset.inserted'), '1', 'clicks must still work after two script failures')
    snap = await snapshot()
    const covered = snap.nodes.find(node => node.name === 'Covered action' && node.ref)!
    await assert.rejects(call('browser_click', { snapshotId: snap.snapshotId, ref: covered.ref }), error => (error as { code?: string }).code === 'target_not_interactable')
    assert.equal(await contents.executeJavaScript('document.body.dataset.covered'), undefined, 'an occluded button must not receive the click')
    snap = await snapshot()
    await call('browser_click', { snapshotId: snap.snapshotId, ref: snap.nodes.find(node => node.name === 'Insert image' && node.ref)!.ref })
    assert.equal(await contents.executeJavaScript('document.body.dataset.inserted'), '2', 'a refused occluded click must not wedge the page')
    snap = await snapshot()
    const password = snap.nodes.find(node => node.name === 'Password' && node.ref)!
    assert.ok(password?.ref)
    assert.equal(((await call('browser_fill', { snapshotId: snap.snapshotId, ref: password.ref, text: 'new-password' })).data as { valueMatches: boolean }).valueMatches, true)
    assert.equal(await contents.executeJavaScript('document.querySelector("[type=password]").value'), 'new-password')
    const input = snap.nodes.find(node => node.name === 'Message' && node.ref)!
    assert.ok(input?.ref)
    const filled = await call('browser_fill', { snapshotId: snap.snapshotId, ref: input.ref!, text: '自动化输入完整验证' })
    assert.equal((filled.data as { valueMatches: boolean }).valueMatches, true)
    snap = await snapshot()
    const apply = snap.nodes.find(node => node.name === 'Apply' && node.ref)!
    await call('browser_click', { snapshotId: snap.snapshotId, ref: apply.ref! })
    await call('browser_wait', { condition: 'text', value: '自动化输入完整验证' })
    assert.equal(await contents.executeJavaScript('document.querySelector("output").textContent'), '自动化输入完整验证')
    snap = await snapshot()
    const custom = snap.nodes.find(node => node.name === 'Custom action' && node.ref)!
    assert.ok(custom?.ref, 'custom non-ARIA targets remain clickable')
    await call('browser_click', { snapshotId: snap.snapshotId, ref: custom.ref! })
    await call('browser_wait', { condition: 'text', value: 'Custom done' })
    assert.ok((await snapshot()).nodes.some(node => node.name === 'Custom done'))
    const frames = (await call('browser_frames')).data as { id: string; main: boolean }[]
    const frame = frames.find(frame => !frame.main)!
    assert.ok(frame)
    const frameSnapshot = (await call('browser_snapshot', { frameId: frame.id })).data as BrowserSnapshot
    const button = frameSnapshot.nodes.find(node => node.name === 'Frame action' && node.ref)!
    await call('browser_click', { snapshotId: frameSnapshot.snapshotId, ref: button.ref! })
    await call('browser_wait', { frameId: frame.id, condition: 'text', value: 'Frame done' })
    const updatedFrame = (await call('browser_snapshot', { frameId: frame.id })).data as BrowserSnapshot
    assert.ok(updatedFrame.nodes.some(node => node.name === 'Frame done'))
    const screenshot = await call('browser_screenshot')
    assert.equal(screenshot.image?.mimeType, 'image/jpeg')
    assert.ok(screenshot.image!.data.length > 100)
    snap = await snapshot()
    await call('browser_scroll', { snapshotId: snap.snapshotId, direction: 'down', pixels: 500 })
    assert.ok(await contents.executeJavaScript('scrollY > 0'))
    await call('browser_press_key', { snapshotId: snap.snapshotId, key: 'Home' })
    // 收起只隐藏视图；后续输入仍落在同一 WebContents，不新开网页或重置登录态。
    host.hide(owner, scope)
    assert.equal((await embedded.list(scope))[0].active, false)
    // 后台登录弹窗保留 opener；操作结束仅关闭子窗口。
    snap = await snapshot()
    const login = snap.nodes.find(node => node.name === 'Open login' && node.ref)!
    const created = once(contents, 'did-create-window')
    await call('browser_click', { snapshotId: snap.snapshotId, ref: login.ref })
    const [popup] = await created as [BrowserWindow, unknown]
    if (popup.webContents.isLoading()) await once(popup.webContents, 'did-finish-load')
    const popupTab = (await embedded.list(scope)).find(item => item.tabId === popup.webContents.id)!
    assert.ok(popupTab, 'native login popup must be discoverable')
    assert.equal(popup.isVisible(), false)
    assert.equal(contents.getURL(), url + '/')
    assert.equal(popup.webContents.session, contents.session)
    assert.equal(await popup.webContents.executeJavaScript('!!window.opener'), true)
    const popupGrant = { id: 'popup-grant', tabId: popupTab.tabId, revision: 1, expiresAt: 0 }
    await embedded.request(scope, { kind: 'grant', grant: popupGrant })
    const popupCall = (tool: BrowserToolName, args: BrowserToolArguments = {}) => embedded.request(scope, { kind: 'execute', operationId: 'popup-' + ++seq, grantId: popupGrant.id, revision: 1, tool, args, deadline: Date.now() + 15_000, expiresAt: 0 })
    const popupSnap = (await popupCall('browser_snapshot')).data as BrowserSnapshot
    await popupCall('browser_click', { snapshotId: popupSnap.snapshotId, ref: popupSnap.nodes.find(node => node.name === 'Complete login' && node.ref)!.ref })
    assert.equal(await contents.executeJavaScript('document.body.dataset.login'), 'done')
    await popupCall('browser_close_tab')
    assert.equal((await embedded.list(scope)).length, 1)
    assert.equal(popup.isDestroyed(), true)
    phase = 'restore'
    const nativeFocusBeforeRestore = contents.isFocused()
    const restored = host.restore(owner, scope)
    assert.equal(contents.isFocused(), nativeFocusBeforeRestore, 'reading saved pages must not change focus')
    assert.equal(restored.activeTabId, 'main')
    assert.equal(restored.tabs[0].url, url + '/')
    assert.deepEqual(restored.tabs[0].navigation, { id: 1, url: url + '/' })
    assert.equal(host.contents(owner, scope).id, contents.id)
    phase = 'reshow'
    host.show(owner, scope, { x: 0, y: 0, width: 900, height: 700 })
    assert.equal(await contents.executeJavaScript('document.querySelector("input").value'), '自动化输入完整验证')
    assert.ok((await snapshot()).nodes.some(node => node.name === 'Custom done'), 'reopening must preserve in-page state, not reload the URL')
    host.hide(owner, scope)
    assert.equal(owner.isFocused(), initialWindowFocus, 'restoring retained pages must not activate a background window: ' + focusEvents.join(', '))
    snap = await snapshot()
    const message = snap.nodes.find(node => node.name === 'Message' && node.ref)!
    await call('browser_fill', { snapshotId: snap.snapshotId, ref: message.ref!, text: '后台继续' })
    assert.equal(await contents.executeJavaScript('document.querySelector("input").value'), '后台继续')
    snap = await snapshot()
    const hiddenApply = snap.nodes.find(node => node.name === 'Apply' && node.ref)!
    await call('browser_click', { snapshotId: snap.snapshotId, ref: hiddenApply.ref! })
    await call('browser_wait', { condition: 'text', value: '后台继续' })
    assert.equal(await contents.executeJavaScript('document.querySelector("output").textContent'), '后台继续')
    assert.equal((await call('browser_screenshot')).image?.mimeType, 'image/jpeg')
    assert.equal((await embedded.list(scope))[0].active, false)
    snap = await snapshot()
    await call('browser_press_key', { snapshotId: snap.snapshotId, key: 'ArrowLeft' })
    snap = await snapshot()
    const dialogButton = snap.nodes.find(node => node.name === 'Dialog action' && node.ref)!
    await call('browser_click', { snapshotId: snap.snapshotId, ref: dialogButton.ref! })
    const dialogs = (await call('browser_dialogs')).data as { id: string; message: string }[]
    assert.equal(dialogs[0]?.message, 'Confirm test action')
    await call('browser_handle_dialog', { dialogId: dialogs[0].id, action: 'dismiss' })
    // 下载使用同一个浏览器分区的登录态；只写入当前测试的临时目录。
    await contents.session.cookies.set({ url, name: 'download-login', value: 'allowed' })
    const waitDownload = async (id: string, state: BrowserDownload['state']) => {
      const deadline = Date.now() + 10_000
      while (Date.now() < deadline) {
        const result = ((await call('browser_list_downloads')).data as BrowserDownload[]).find(item => item.id === id)
        if (result?.state === state) return result
        await new Promise(resolve => setTimeout(resolve, 20))
      }
      throw new Error('download did not reach ' + state)
    }
    const file = (await call('browser_download', { url: url + '/download-redirect', filename: 'report.bin' })).data as BrowserDownload
    const complete = await waitDownload(file.id, 'complete')
    assert.equal(complete.path, join(downloadsDir, 'report.bin'))
    assert.equal(readFileSync(complete.path!, 'utf8'), 'download-fixture')
    const duplicate = (await call('browser_download', { url: url + '/download-file', filename: 'report.bin' })).data as BrowserDownload
    assert.equal((await waitDownload(duplicate.id, 'complete')).path, join(downloadsDir, 'report (1).bin'))
    const slow = (await call('browser_download', { url: url + '/download-slow' })).data as BrowserDownload
    assert.equal(slow.state, 'in_progress')
    assert.equal(slow.path, undefined)
    assert.ok(slow.totalBytes > 0)
    await assert.rejects(embedded.request({ ...scope, sessionId: 'other-session' }, { kind: 'execute', tool: 'browser_cancel_download', args: { downloadId: slow.id }, operationId: 'other-download', grantId: grant.id, revision: grant.revision, deadline: Date.now() + 10_000 }), /tab_not_granted/)
    await call('browser_cancel_download', { downloadId: slow.id })
    assert.equal((await waitDownload(slow.id, 'interrupted')).error, 'cancelled')
    await call('browser_navigate', { url: url + '/next' })
    assert.ok((await snapshot()).nodes.some(node => node.name === 'Next page'))
    await assert.rejects(embedded.request({ ...scope, sessionId: 'other-session' }, { kind: 'pause', grantId: grant.id }), /tab_not_granted/)
    await embedded.request(scope, { kind: 'pause', grantId: grant.id })
    await assert.rejects(snapshot(), /paused/)
    grant.revision++
    await embedded.request(scope, { kind: 'resume', grant })
    assert.ok((await snapshot()).snapshotId)
    const revoked = (await call('browser_download', { url: url + '/download-revoked' })).data as BrowserDownload
    assert.equal(revoked.state, 'in_progress')
    const nativeItem = new Promise<import('electron').DownloadItem>(resolve => contents.session.once('will-download', (_event, item) => resolve(item)))
    const nativeStart = call('browser_download', { url: url + '/download-revoke-item' })
    const item = await nativeItem
    await nativeStart
    const done = once(item, 'done')
    await embedded.request(scope, { kind: 'revoke', grantId: grant.id })
    assert.equal((await done)[1], 'cancelled')
    assert.equal(existsSync(complete.path!), true, 'revocation must preserve completed files')
    assert.equal(contents.debugger.isAttached(), false, 'revocation must detach the debugger')
    assert.equal(contents.getBackgroundThrottling(), backgroundThrottling, 'revocation must restore background throttling')
    // 焦点断言放在恢复步骤之后、原生 confirm 测试之前，避免把后续对话框的系统激活归因于恢复。
    assert.equal(host.has(owner, scope), true, 'revoking automation never closes the user page')
    host.close(owner, scope)
    assert.deepEqual(await embedded.list(scope), [])
    const focusBeforeOpen = owner.isFocused()
    const opened = await embedded.open(scope, url, new AbortController().signal)
    assert.equal((await embedded.list(scope))[0].tabId, opened.tabId)
    assert.equal((await embedded.list(scope))[0].active, false)
    assert.equal(host.restore(owner, scope).tabs.length, 1, 'a normal new tab is accessible from the client tab strip')
    assert.equal(host.has(owner, scope), false, 'new tabs must not recreate or replace the main page')
    assert.equal(owner.isFocused(), focusBeforeOpen, 'a new background tab must not change the current window focus')
    assert.equal(host.closeAutomation(scope, opened.tabId), true)
    assert.deepEqual(await embedded.list(scope), [])
    console.log('内置浏览器自动化冒烟通过：链接新页签、页签 opener、后台发现、密码填写、弹窗 opener、弹窗关闭、表单、iframe、截图、导航、后台继续、会话隔离、脚本异常后原生点击及遮挡目标拒绝、登录态下载、下载重名避让、进度、取消及撤权清理')
  } finally {
    host.release()
    owner.destroy()
    site.closeAllConnections()
    site.close()
  }
}).then(() => app.exit(0)).catch(error => { console.error(error); app.exit(1) })
