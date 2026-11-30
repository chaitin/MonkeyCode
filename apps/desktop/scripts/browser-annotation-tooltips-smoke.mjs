/**
 * [INPUT]: 真实 Electron、生产批注会话与可信工具条。
 * [OUTPUT]: 验证全部按钮悬浮提示、禁用发送、动态文案、焦点与 Escape、窄视口防裁切和按钮位置稳定。
 * [POS]: 隔离临时 profile，不加载用户网页；--legacy 使用 Electron 22，不替代 Win7 实机验收。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { electronBinary, electronEnvironment } from './electron-environment.mjs'

const root = fileURLToPath(new URL('../../..', import.meta.url))
const require = createRequire(import.meta.url)
const { _electron } = require('playwright-core')
const { build } = createRequire(join(root, 'apps/browser-extension/package.json'))('esbuild')
const legacy = process.argv.includes('--legacy')
const directory = mkdtempSync(join(tmpdir(), 'monkeyai-annotation-tooltips-'))
const output = join(root, '.cache', 'browser-annotation-tooltips' + (legacy ? '-legacy' : ''))
mkdirSync(output, { recursive: true })
await build({
  stdin: {
    contents: `
      import { app, BrowserWindow } from 'electron'
      import { BrowserAnnotationSession } from ${JSON.stringify(join(root, 'apps/desktop/src/main/browser/annotation-session.ts'))}
      import { installDesktopPlatform } from ${JSON.stringify(join(root, 'apps/desktop/src/platform/index.ts'))}
      import { ${legacy ? 'platform' : 'modernPlatform'} as platform } from ${JSON.stringify(join(root, legacy ? 'apps/desktop-win7/src/adapters/platform.ts' : 'apps/desktop/src/platform/modern.ts'))}
      app.setPath('userData', ${JSON.stringify(join(directory, 'profile'))})
      installDesktopPlatform(platform)
      app.whenReady().then(async () => {
        const win = new BrowserWindow({ width: 640, height: 400, show: true, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } })
        await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<html lang="zh-CN"><title>批注提示验收</title></html>'))
        const session = new BrowserAnnotationSession(win, { accountId: 'tooltip-test', sessionId: 'tooltip-test', tabId: 'main' }, win.webContents, async value => value, () => {}, () => {}, () => 'zh-CN')
        session.bounds = { x: 0, y: 0, width: 640, height: 360 }
        session.active = true
        await session.showToolbar()
        globalThis.tooltipSmoke = { win, session }
      })
    `,
    resolveDir: root, sourcefile: 'annotation-tooltips-main.ts', loader: 'ts',
  },
  outfile: join(directory, 'main.cjs'), bundle: true, platform: 'node', format: 'cjs',
  target: legacy ? 'node16' : 'node22', external: ['electron'],
})
const app = await _electron.launch({
  executablePath: legacy ? createRequire(join(root, 'apps/desktop-win7/package.json'))('electron') : electronBinary(),
  args: [join(directory, 'main.cjs')], env: electronEnvironment(),
})
try {
  const page = await app.firstWindow()
  await page.waitForFunction(() => document.title === '批注提示验收')
  const read = expression => app.evaluate(async (_electron, expression) => {
    const surface = globalThis.tooltipSmoke?.session.toolbar
    return surface ? surface.view.webContents.executeJavaScript(expression) : null
  }, expression)
  const waitFor = async (read, accept = Boolean) => {
    let value
    for (let start = Date.now(); Date.now() - start < 10000;) {
      value = await read()
      if (accept(value)) return value
      await new Promise(resolve => setTimeout(resolve, 30))
    }
    throw new Error('工具条提示等待超时：' + JSON.stringify(value))
  }
  await waitFor(() => read('Boolean(document.querySelector("#toolbar-tooltip"))'))
  const move = point => app.evaluate((_electron, point) => {
    globalThis.tooltipSmoke.session.toolbar.view.webContents.sendInputEvent({ type: 'mouseMove', ...point })
  }, point)
  const geometry = action => app.evaluate(async (_electron, action) => {
    const session = globalThis.tooltipSmoke.session
    const rect = await session.toolbar.view.webContents.executeJavaScript('(()=>{const r=document.querySelector(' + JSON.stringify('[data-action="' + action + '"]') + ').getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height,visible:r.bottom<=innerHeight&&r.right<=innerWidth}})()')
    return { ...rect, screenY: session.toolbarBounds().y + rect.y }
  }, action)
  const hide = async () => {
    await move({ x: 2, y: 2 })
    await waitFor(() => read('document.querySelector("#toolbar-tooltip").hidden'))
  }
  const hover = async (action, label) => {
    await hide()
    const before = await waitFor(() => geometry(action), rect => rect.visible)
    await move({ x: Math.round(before.x + before.width / 2), y: Math.round(before.y + before.height / 2) })
    await waitFor(() => read('(()=>{const e=document.querySelector("#toolbar-tooltip"),b=document.querySelector(' + JSON.stringify('[data-action="' + action + '"]') + ');return {visible:!e.hidden,text:e.textContent,button:b.getBoundingClientRect().toJSON(),width:innerWidth,height:innerHeight,hover:b.matches(":hover")}})()'), value => value.visible && value.text === label)
    const hint = await waitFor(() => read('(()=>{const e=document.querySelector("#toolbar-tooltip"),r=e.getBoundingClientRect(),s=document.querySelector(".shell").getBoundingClientRect();return{left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:innerWidth,height:innerHeight,shellTop:s.top,shellBottom:s.bottom}})()'), value => value.shellBottom <= value.height)
    assert.ok(hint.left >= 0 && hint.right <= hint.width && hint.top >= 0 && hint.bottom <= hint.shellTop, '提示必须完整可见且不遮住按钮：' + JSON.stringify(hint))
    assert.equal((await geometry(action)).screenY, before.screenY, '显示提示不得移动按钮')
    assert.equal(await read('document.querySelector(' + JSON.stringify('[data-action="' + action + '"]') + ').getAttribute("aria-describedby")'), 'toolbar-tooltip')
  }
  const captureLabel = '截取屏幕截图'
  assert.equal(await read('document.querySelector("[data-action=capture]").getAttribute("aria-label")'), captureLabel)
  for (const [action, label] of [
    ['drag', '移动批注工具条'], ['capture', captureLabel], ['visibility', '隐藏标记'],
    ['compare', '按住查看原网页'], ['discard', '丢弃全部批注'],
    ['send', '发送批注；按住 Ctrl 或 ⌘ 仅加入聊天'], ['close', '退出批注，保留草稿'],
  ]) await hover(action, label)
  assert.equal(await read('document.querySelector("#send").disabled'), true, '禁用发送仍显示说明')
  assert.equal(await read('document.querySelectorAll(".toolbar button[title]").length'), 0, '不得叠加系统原生提示')
  await app.evaluate(async () => { await globalThis.tooltipSmoke.session.toolbar.update({ hidden: true }) })
  await hover('visibility', '显示标记')
  await app.evaluate(async () => { await globalThis.tooltipSmoke.session.toolbar.update({ hidden: false }) })
  await hover('visibility', '隐藏标记')
  await hide()
  await app.evaluate(() => {
    const c = globalThis.tooltipSmoke.session.toolbar.view.webContents
    c.focus(); c.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' }); c.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' })
  })
  await waitFor(() => read('!document.querySelector("#toolbar-tooltip").hidden&&document.activeElement.hasAttribute("aria-describedby")'))
  await app.evaluate(() => {
    const c = globalThis.tooltipSmoke.session.toolbar.view.webContents
    c.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); c.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
  })
  await waitFor(() => read('document.querySelector("#toolbar-tooltip").hidden'))
  assert.equal(await app.evaluate(() => globalThis.tooltipSmoke.session.active), true, 'Escape 先收起提示，不退出批注')
  await app.evaluate(() => { globalThis.tooltipSmoke.session.layout({ x: 0, y: 0, width: 220, height: 360 }) })
  await waitFor(() => read('innerWidth === 220 && document.getElementById("send").getBoundingClientRect().bottom <= innerHeight'))
  await hover('send', '发送批注；按住 Ctrl 或 ⌘ 仅加入聊天')
  await app.evaluate(async () => {
    const view = globalThis.tooltipSmoke.session.toolbar.view
    const image = await view.withFrameCapture(() => view.webContents.capturePage())
    return image.toPNG().toString('base64')
  }).then(png => writeFileSync(join(output, 'toolbar-tooltip.png'), Buffer.from(png, 'base64')))
  await hide()
  console.log(JSON.stringify({ ok: true, electron: await app.evaluate(() => process.versions.electron), buttons: 7, disabledSend: true, dynamicLabel: true, keyboard: true, narrowViewport: true, stableButtons: true, output }))
} finally {
  await app.evaluate(() => {
    const state = globalThis.tooltipSmoke
    if (state) { state.session.toolbar.dispose(); state.win.destroy() }
  }).catch(() => {})
  await app.close()
}
