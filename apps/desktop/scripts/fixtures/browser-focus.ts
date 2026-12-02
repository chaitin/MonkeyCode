/**
 * [INPUT]: 依赖真实 Electron、内置浏览器宿主与自动化工具，使用临时窗口及本机网页。
 * [OUTPUT]: 验证浏览器可见/收起/导航/后台执行时的原生焦点和聊天框输入。
 * [POS]: 抢焦点回归夹具；前台切换仅用于建立测试条件，不操作用户页面。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { app, BrowserWindow } from 'electron'
import { installDesktopPlatform } from '../../src/platform'
import { modernPlatform } from '../../src/platform/modern'
import { BrowserHost } from '../../src/main/browser-host'
import { EmbeddedBrowser } from '../../src/main/browser/embedded'
import { bindEmbeddedBrowser } from '../../src/main/browser/research'
import type { BrowserSnapshot, BrowserToolArguments, BrowserToolName } from '@monkeyai/protocol/browser'

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
async function until(read: () => boolean, message: string): Promise<void> {
  for (let n = 0; n < 100; n++) { if (read()) return; await delay(20) }
  assert.fail(message)
}
app.setPath('userData', process.argv[2])
app.whenReady().then(async () => {
  installDesktopPlatform(modernPlatform)
  const site = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.end(`<!doctype html><title>Focus test</title><input aria-label="Web input" autofocus>
      <button onclick="document.querySelector('input').focus()">Focus web input</button>
      <button onclick="setTimeout(()=>location.href='/delayed',100)">Delayed navigation</button>
      <a href="/next">Navigate</a><div style="height:2000px"></div>
      <script>setTimeout(()=>document.querySelector('input').focus(),150);</script>`)
  })
  site.listen(0, '127.0.0.1')
  await once(site, 'listening')
  const url = `http://127.0.0.1:${(site.address() as { port: number }).port}`
  const owner = new BrowserWindow({ show: false, width: 1000, height: 700, webPreferences: { sandbox: true } })
  const other = new BrowserWindow({ show: false, width: 350, height: 200, webPreferences: { sandbox: true } })
  const host = new BrowserHost()
  bindEmbeddedBrowser(host)
  const embedded = new EmbeddedBrowser()
  const scope = { accountId: 'focus-account', sessionId: 'focus-session' }
  const events: string[] = []
  let phase = 'setup', seq = 0, foregroundChecks = 0, externalSwitches = 0
  try {
    await owner.loadURL('data:text/html,<title>Chat test</title><input id="chat" autofocus>')
    await other.loadURL('data:text/html,<title>Other window</title><input autofocus>')
    host.navigate(owner, scope, url)
    const contents = host.contents(owner, scope)
    if (contents.isLoading()) await once(contents, 'did-finish-load')
    host.show(owner, scope, { x: 450, y: 0, width: 500, height: 600 })
    contents.on('focus', () => events.push(phase + ':browser-focus'))
    owner.webContents.on('blur', () => events.push(phase + ':chat-blur'))
    owner.on('focus', () => events.push(phase + ':owner-focus'))
    owner.on('blur', () => events.push(phase + ':owner-blur'))
    other.on('blur', () => events.push(phase + ':other-blur'))
    owner.show()
    app.focus({ steal: true }) // 只在夹具初始化建立前台条件，产品自动化路径禁止激活窗口。
    owner.focus()
    await until(() => owner.isFocused(), 'test window could not acquire initial focus')
    owner.webContents.focus()
    await until(() => owner.webContents.isFocused(), 'chat could not acquire initial keyboard focus')
    await owner.webContents.executeJavaScript('document.querySelector("input").focus(); true')
    const grant = { id: 'focus-grant', tabId: contents.id, revision: 1, expiresAt: Date.now() + 60_000 }
    phase = 'grant'
    await embedded.request(scope, { kind: 'grant', grant })
    const call = async (tool: BrowserToolName, args: BrowserToolArguments = {}) => {
      phase = tool
      return embedded.request(scope, { kind: 'execute', operationId: 'focus-' + ++seq, grantId: grant.id, revision: grant.revision, tool, args, deadline: Date.now() + 10_000, expiresAt: Date.now() + 60_000 })
    }
    const snapshot = async () => (await call('browser_snapshot')).data as BrowserSnapshot
    const originalFocus = owner.webContents.focus.bind(owner.webContents)
    owner.webContents.focus = () => {
      assert.equal(owner.isFocused(), true, 'product must never restore focus while another window/application is foreground')
      assert.equal(owner.webContents.isFocused(), false, 'product must not repeatedly refocus an already focused chat')
      originalFocus()
    }
    const assertChat = (label: string) => {
      // 运行中的客户端或用户可随时切回其他应用；不允许测试为了维持前台而反复激活窗口。
      if (!owner.isFocused()) { externalSwitches++; return }
      foregroundChecks++
      assert.equal(owner.webContents.isFocused(), true, label + ': chat lost native keyboard focus; ' + events.join(', '))
      if (host.automationPages(scope)[0]?.active) assert.equal(contents.isFocused(), false, label + ': visible browser took native keyboard focus')
    }
    assertChat('grant')
    for (const hidden of [false, true]) {
      phase = hidden ? 'hide' : 'show'
      if (hidden) host.hide(owner, scope)
      for (let n = 0; n < 3; n++) {
        let snap = await snapshot()
        const input = snap.nodes.find(node => node.name === 'Web input' && node.ref)!
        await call('browser_fill', { snapshotId: snap.snapshotId, ref: input.ref!, text: 'agent input ' + n })
        assertChat('fill ' + hidden)
        snap = await snapshot()
        const button = snap.nodes.find(node => node.name === 'Focus web input' && node.ref)!
        await call('browser_click', { snapshotId: snap.snapshotId, ref: button.ref! })
        await delay(50)
        assertChat('click ' + hidden)
        snap = await snapshot()
        await call('browser_press_key', { snapshotId: snap.snapshotId, key: 'ArrowLeft' })
        assertChat('key ' + hidden)
      }
      await call('browser_screenshot')
      assertChat('screenshot ' + hidden)
      await call('browser_navigate', { url: url + '/next' })
      await delay(300)
      assertChat('navigate ' + hidden)
      const snap = await snapshot()
      const button = snap.nodes.find(node => node.name === 'Delayed navigation' && node.ref)!
      await call('browser_click', { snapshotId: snap.snapshotId, ref: button.ref! })
      await delay(500)
      assertChat('delayed navigation ' + hidden)
      // 按原生焦点选择输入目标，不把测试输入强制定向给聊天页。
      phase = 'chat-typing'
      const focused = owner.webContents.isFocused() ? owner.webContents : contents
      if (owner.isFocused()) {
        await focused.insertText('z')
        await delay(50)
        assert.ok((await owner.webContents.executeJavaScript('document.querySelector("input").value')).includes('z'), 'chat must still receive subsequent typing')
      }
    }
    phase = 'other-window-setup'
    other.show()
    app.focus({ steal: true }) // 建立“另一个窗口前台”的测试条件；随后只观察自动化是否改变它。
    other.focus()
    other.webContents.focus()
    await until(() => other.isFocused(), 'other test window did not receive focus')
    const before = events.length
    for (const hidden of [false, true]) {
      if (hidden) host.hide(owner, scope)
      else host.show(owner, scope, { x: 450, y: 0, width: 500, height: 600 })
      await call('browser_navigate', { url: url + '/background' })
      const snap = await snapshot()
      const input = snap.nodes.find(node => node.name === 'Web input' && node.ref)!
      await call('browser_fill', { snapshotId: snap.snapshotId, ref: input.ref!, text: 'background' })
      await delay(300)
      assert.equal(owner.isFocused(), false, 'background automation must not activate its owner window')
      if (other.isFocused()) assert.equal(other.webContents.isFocused(), true)
      else externalSwitches++ // 用户或运行中的客户端切到第三个应用，不应被测试误判成宿主激活。
    }
    assert.equal(events.slice(before).some(event => event.endsWith(':owner-focus')), false, 'owner window must never activate in the background')
    assert.ok(foregroundChecks >= 5, 'must exercise real foreground chat focus, not only background cases')
    await embedded.request(scope, { kind: 'revoke', grantId: grant.id })
    console.log('内置浏览器焦点冒烟通过：可见/隐藏的点击、输入、按键、截图、立即/延迟导航均保持聊天输入，其他窗口前台时不激活宿主')
    console.log('焦点校验次数：', { foregroundChecks, externalSwitches })
  } catch (error) {
    if (process.platform === 'darwin') {
      try { console.error('系统当前前台应用：', execFileSync('osascript', ['-l', 'JavaScript', '-e', 'ObjC.import("AppKit"); $.NSWorkspace.sharedWorkspace.frontmostApplication.localizedName.js'], { encoding: 'utf8' }).trim()) } catch { /* 诊断失败不掩盖原测试失败。 */ }
    }
    console.error('焦点测试阶段：', phase, events); throw error
  }
  finally { host.release(); owner.destroy(); other.destroy(); site.close() }
}).then(() => app.exit(0)).catch(error => { console.error(error); app.exit(1) })
