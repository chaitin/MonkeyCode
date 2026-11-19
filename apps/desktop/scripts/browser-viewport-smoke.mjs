/**
 * [INPUT]: 真实 Electron、生产 BrowserHost/平台、可滚动回环页面与可选的待检查网址。
 * [OUTPUT]: 对照独立窗口与内置视图的实际尺寸、页面顶部和滚轮输入；--native 在 macOS 额外走系统命中测试。
 * [POS]: 独立临时 profile，不读取用户账号、不修改待检查网页；原生输入仅投递到本测试的前台窗口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { electronBinary, electronEnvironment } from './electron-environment.mjs'

const root = fileURLToPath(new URL('../../..', import.meta.url))
const require = createRequire(import.meta.url)
const { _electron } = require('playwright-core')
const { build } = createRequire(new URL('../../browser-extension/package.json', import.meta.url))('esbuild')
const directory = mkdtempSync(join(tmpdir(), 'monkeyai-browser-viewport-'))
const output = join(root, '.cache/browser-viewport-smoke')
mkdirSync(output, { recursive: true })
const native = process.argv.includes('--native')
const urlIndex = process.argv.indexOf('--url')
const target = urlIndex >= 0 ? process.argv[urlIndex + 1] : undefined
if (urlIndex >= 0 && !target) throw new Error('--url 需要待检查的网址')

if (native) {
  if (process.platform !== 'darwin') throw new Error('--native 当前仅支持 macOS')
  writeFileSync(join(directory, 'wheel.m'), `
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#include <unistd.h>
int main(int argc, char **argv) {
  @autoreleasepool {
    if (!AXIsProcessTrusted() || !CGPreflightPostEventAccess()) {
      fputs("原生滚轮测试需要已有的辅助功能权限，不会自动申请权限。\\n", stderr);
      return 2;
    }
    if (argc == 1) return 0;
    pid_t pid = atoi(argv[1]);
    if ([NSWorkspace sharedWorkspace].frontmostApplication.processIdentifier != pid) return 3;
    CGPoint point = CGPointMake(atof(argv[2]), atof(argv[3]));
    CGEventRef current = CGEventCreate(NULL);
    CGPoint previous = CGEventGetLocation(current);
    CFRelease(current);
    CGEventRef move = CGEventCreateMouseEvent(NULL, kCGEventMouseMoved, point, kCGMouseButtonLeft);
    CGEventPost(kCGHIDEventTap, move);
    CFRelease(move);
    usleep(100000);
    if ([NSWorkspace sharedWorkspace].frontmostApplication.processIdentifier != pid) return 3;
    CGEventRef wheel = CGEventCreateScrollWheelEvent(NULL, kCGScrollEventUnitPixel, 1, -360);
    CGEventSetLocation(wheel, point);
    CGEventPost(kCGHIDEventTap, wheel);
    CFRelease(wheel);
    usleep(150000);
    CGWarpMouseCursorPosition(previous);
    return 0;
  }
}
`)
  const compiled = spawnSync('clang', ['-x', 'objective-c', '-fobjc-arc', '-framework', 'AppKit', '-framework', 'ApplicationServices', join(directory, 'wheel.m'), '-o', join(directory, 'wheel')], { encoding: 'utf8', timeout: 30000 })
  if (compiled.status !== 0) throw new Error(compiled.stderr || '原生输入辅助程序编译失败')
  const access = spawnSync(join(directory, 'wheel'), [], { encoding: 'utf8' })
  if (access.status !== 0) throw new Error(access.stderr || '原生输入权限不可用')
}

const fixture = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>浏览器滚动回归</title><style>*{box-sizing:border-box}body{margin:0;background:#fff;font:16px sans-serif}h1{margin:0;padding:18px;background:#ff00aa;height:64px}main{height:2200px;padding:24px}footer{height:64px;background:#00ddaa}</style><h1>顶部必须完整可见</h1><main>长页面</main><footer>底部必须可达</footer><script>window.wheels=0;addEventListener("wheel",()=>window.wheels++,{passive:true})</script></html>'
const server = createServer((_request, response) => { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(fixture) })
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const fixtureUrl = 'http://127.0.0.1:' + server.address().port
const entry = `
import { app, BrowserWindow } from 'electron'
import { BrowserHost } from ${JSON.stringify(join(root, 'apps/desktop/src/main/browser-host.ts'))}
import { modernPlatform } from ${JSON.stringify(join(root, 'apps/desktop/src/platform/modern.ts'))}
import { installDesktopPlatform } from ${JSON.stringify(join(root, 'apps/desktop/src/platform/index.ts'))}
app.setPath('userData', ${JSON.stringify(join(directory, 'profile'))})
installDesktopPlatform(modernPlatform)
app.whenReady().then(async () => {
  const options = { useContentSize: true, width: 900, height: 900, show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } }
  const plain = new BrowserWindow(options), wrapped = new BrowserWindow(options)
  // Playwright 连接时等待全部已创建页面；工作台之外的窗口主页面也必须完成首次导航。
  await Promise.all([plain.loadURL('data:text/html,<title>独立窗口对照</title>'), wrapped.loadURL('data:text/html,<title>内置浏览器对照</title>')])
  const workbench = modernPlatform.createWorkbench(-2, wrapped.id, { sandbox: true, contextIsolation: true, nodeIntegration: false })
  workbench.setBounds({ x: 0, y: 0, width: 900, height: 900 })
  workbench.setVisible(true)
  const owner = {
    id: -2, webContents: workbench.webContents,
    isDestroyed: () => wrapped.isDestroyed(), isFocused: () => wrapped.isFocused(),
    isVisible: () => wrapped.isVisible(), isMinimized: () => wrapped.isMinimized(),
    getContentSize: () => wrapped.getContentSize(),
    restore: () => wrapped.restore(), show: () => wrapped.show(), focus: () => wrapped.focus(),
    on: wrapped.on.bind(wrapped), once: wrapped.once.bind(wrapped), removeListener: wrapped.removeListener.bind(wrapped),
  }
  await workbench.webContents.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<!doctype html><style>body{margin:0;background:#222;color:white}header{height:160px;background:#222}section{position:absolute;left:31px;top:160px;width:849px;height:732px;background:#999}</style><header>浏览器工具栏</header><section></section>'))
  const browser = new BrowserHost({ workspace: async () => ${JSON.stringify(directory)} })
  const scope = { accountId: 'viewport-test', sessionId: 'viewport-session', tabId: 'main' }
  globalThis.viewportSmoke = { plain, wrapped, workbench, owner, browser, scope, bounds: { x: 31, y: 160, width: 849, height: 732, radius: 22, squareTop: true } }
}).catch(error => { console.error(error); app.exit(1) })
`
await build({ stdin: { contents: entry, resolveDir: root, sourcefile: 'browser-viewport-main.ts', loader: 'ts' }, outfile: join(directory, 'main.cjs'), bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: ['electron'] })

let app
try {
  app = await _electron.launch({ executablePath: electronBinary(), args: [join(directory, 'main.cjs')], env: electronEnvironment(), timeout: 30000 })
  const control = await app.firstWindow()
  await control.waitForFunction(() => document.readyState === 'complete')
  await app.evaluate(async () => {
    for (let i = 0; !globalThis.viewportSmoke && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 30))
    if (!globalThis.viewportSmoke) throw new Error('浏览器夹具启动失败')
  })
  const read = kind => app.evaluate(async (_electron, kind) => {
    const s = globalThis.viewportSmoke
    const c = kind === 'plain' ? s.plain.webContents : s.browser.contents(s.owner, s.scope)
    return c.executeJavaScript('(()=>{const e=document.querySelector(".title,h1"),r=e?.getBoundingClientRect();return{viewport:{width:innerWidth,height:innerHeight},scroll:{y:scrollY,max:document.scrollingElement.scrollHeight-innerHeight},title:r?{top:r.top,bottom:r.bottom}:null,wheels:window.wheels??null}})()')
  }, kind)
  const load = async (kind, url) => {
    await app.evaluate(async (_electron, { kind, url }) => {
      const s = globalThis.viewportSmoke
      if (kind === 'plain') { s.plain.show(); s.plain.setContentSize(s.bounds.width, s.bounds.height); await s.plain.loadURL(url) }
      else {
        s.wrapped.show()
        s.browser.navigate(s.owner, s.scope, url)
        await s.browser.ready(s.owner, s.scope)
        s.browser.show(s.owner, s.scope, s.bounds)
      }
      const c = kind === 'plain' ? s.plain.webContents : s.browser.contents(s.owner, s.scope)
      await c.executeJavaScript('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))')
    }, { kind, url })
  }
  const wheel = async kind => {
    const destination = await app.evaluate((_electron, kind) => {
      const s = globalThis.viewportSmoke, window = kind === 'plain' ? s.plain : s.wrapped
      window.show(); window.focus()
      const bounds = window.getContentBounds(), offset = kind === 'plain' ? { x: 0, y: 0 } : s.bounds
      const c = kind === 'plain' ? s.plain.webContents : s.browser.contents(s.owner, s.scope)
      c.focus()
      return { pid: process.pid, x: bounds.x + offset.x + 150, y: bounds.y + offset.y + 300 }
    }, kind)
    if (native) {
      await app.evaluate(({ app }) => app.focus({ steal: true }))
      const sent = spawnSync(join(directory, 'wheel'), [String(destination.pid), String(destination.x), String(destination.y)], { encoding: 'utf8', timeout: 5000 })
      assert.equal(sent.status, 0, '系统滚轮投递失败：' + sent.stderr)
    } else {
      await app.evaluate((_electron, kind) => {
        const s = globalThis.viewportSmoke, c = kind === 'plain' ? s.plain.webContents : s.browser.contents(s.owner, s.scope)
        c.sendInputEvent({ type: 'mouseMove', x: 150, y: 300 })
        c.sendInputEvent({ type: 'mouseWheel', x: 150, y: 300, deltaX: 0, deltaY: -360, canScroll: true })
      }, kind)
    }
    for (let i = 0; i < 50; i++) {
      const state = await read(kind)
      if (state.wheels > 0 && state.scroll.y > 0) return state
      await new Promise(resolve => setTimeout(resolve, 30))
    }
    return read(kind)
  }
  const results = {}
  for (const kind of ['plain', 'wrapped']) {
    await load(kind, fixtureUrl)
    const before = await read(kind)
    assert.deepEqual(before.viewport, { width: 849, height: 732 })
    assert.equal(before.title.top, 0, kind + ' 页面顶部不能移到视口外')
    assert.ok(before.scroll.max > 1000)
    const after = await wheel(kind)
    results[kind] = { before, after }
    assert.ok(after.wheels > 0, kind + ' 没有收到滚轮事件：' + JSON.stringify(results))
    assert.ok(after.scroll.y > 0, kind + ' 收到滚轮但没有滚动：' + JSON.stringify(results))
    await app.evaluate(async (_electron, kind) => {
      const s = globalThis.viewportSmoke, c = kind === 'plain' ? s.plain.webContents : s.browser.contents(s.owner, s.scope)
      await c.executeJavaScript('scrollTo(0,document.scrollingElement.scrollHeight)')
    }, kind)
    const bottom = await read(kind)
    assert.ok(Math.abs(bottom.scroll.y - bottom.scroll.max) < 2, kind + ' 页面底部必须可达')
    if (kind === 'plain') await app.evaluate(() => globalThis.viewportSmoke.plain.hide())
  }
  if (target) {
    results.target = {}
    for (const kind of ['plain', 'wrapped']) {
      await load(kind, target)
      results.target[kind] = await read(kind)
      const image = await app.evaluate(async (_electron, kind) => {
        const s = globalThis.viewportSmoke, c = kind === 'plain' ? s.plain.webContents : s.browser.contents(s.owner, s.scope)
        return (await c.capturePage()).toPNG().toString('base64')
      }, kind)
      writeFileSync(join(output, kind + '.png'), Buffer.from(image, 'base64'))
    }
    assert.deepEqual(results.target.plain.viewport, results.target.wrapped.viewport)
    assert.ok(Math.abs(results.target.plain.title.top - results.target.wrapped.title.top) < 2, '同一网页在内置视图内出现额外顶部裁切')
  }
  console.log(JSON.stringify({ ok: true, input: native ? '系统原生滚轮' : '定向渲染器滚轮', results, output }, null, 2))
} finally {
  if (app) await app.close()
  await new Promise(resolve => server.close(resolve))
}
