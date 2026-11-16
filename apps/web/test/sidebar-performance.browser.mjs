/**
 * [INPUT]: 真实侧栏、隔离历史摘要、现代 Chromium 与可选 Electron 22 兼容产物。
 * [OUTPUT]: 验证 100/1000/5000 条历史的有界绘制、开合耗时、首尾滚动、跨屏选择、焦点与菜单锚点、后续项目位置变化。
 * [POS]: node apps/web/test/sidebar-performance.browser.mjs [--electron22]；不连接真实账号，不代替 Win7 真机。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, createServer, preview } from 'vite'
import { buildWin7Css } from '../../../scripts/build-win7-css.mjs'
import { electronEnvironment } from '../../desktop/scripts/electron-environment.mjs'

const require = createRequire(import.meta.url)
const { chromium, _electron } = require('playwright')
const root = fileURLToPath(new URL('..', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'sidebar-history-'))
const legacy = process.argv.includes('--electron22')
const errors = [], reports = []
const setup = [
  "const sidebarSessions = (await import('../src/features/sessions/store')).useSessions;",
  "const sidebarProjects = (await import('../src/features/projects/store')).useProjects;",
  "window.addEventListener('preview:sidebar-history', event => {",
  "  const { count, open = false, second = false } = event.detail;",
  "  const now = Date.now();",
  "  const tasks = Array.from({ length: count }, (_, index) => ({ id: 'history-' + index, title: '历史任务 ' + index, cwd: '/history', projectId: 'history-project', status: index === 3 ? 'running' : 'idle', updatedAt: new Date(now - index * 1000).toISOString() }));",
  "  const secondTasks = second ? Array.from({ length: count }, (_, index) => ({ ...tasks[index], id: 'second-' + index, projectId: 'second-project' })) : [];",
  "  sidebarSessions.setState({ sessions: [...tasks, ...secondTasks], views: {}, attention: {} });",
  "  sidebarProjects.setState({ loaded: true, projects: [{ id: 'history-project', name: '历史任务项目', cwd: '/history', createdAt: '', expanded: open }, ...(second ? [{ id: 'second-project', name: '第二个项目', cwd: '/second', createdAt: '', expanded: true }] : [])], setExpanded: async (id, expanded) => sidebarProjects.setState(state => ({ projects: state.projects.map(project => project.id === id ? { ...project, expanded } : project) })) });",
  "  document.documentElement.dataset.sidebarHistory = String(count);",
  "});",
].join('\n')
const config = {
  root, configFile: join(root, 'vite.config.ts'), logLevel: 'error', cacheDir: join(output, 'vite-cache'),
  plugins: [{
    name: 'sidebar-history-fixture',
    transform(code, id) {
      if (id !== join(root, 'test/session-controls-preview.ts')) return
      return (legacy ? "import '../src/app/legacy';\n" : '') + code + '\n' + setup
    },
  }],
}
let server, browser, app, window
try {
  if (legacy) {
    const outDir = join(output, 'dist-win7')
    await build({ ...config, mode: 'win7', build: { outDir, cssCodeSplit: false, reportCompressedSize: false, rollupOptions: { input: join(root, 'test/session-controls-preview.html') } } })
    await buildWin7Css(outDir, { reportFile: join(output, 'win7-css.json'), pages: ['test/session-controls-preview.html'] })
    server = await preview({ ...config, build: { outDir }, preview: { host: '127.0.0.1', port: 0 } })
    const main = join(output, 'electron22.cjs')
    writeFileSync(main, [
      "const { app, BrowserWindow } = require('electron');",
      "app.setPath('userData', " + JSON.stringify(join(output, 'profile')) + ");",
      "app.whenReady().then(() => { app.dock?.hide(); new BrowserWindow({ show: false, width: 1440, height: 902, useContentSize: true, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } }).loadURL('about:blank'); });",
    ].join('\n'))
    const load = createRequire(new URL('../../desktop-win7/package.json', import.meta.url))
    app = await _electron.launch({ executablePath: load('electron'), args: [main], env: electronEnvironment(), timeout: 30000 })
    window = await app.firstWindow()
    const versions = await app.evaluate(() => ({ electron: process.versions.electron, chrome: process.versions.chrome }))
    assert.match(versions.electron, /^22\./)
    console.log(JSON.stringify(versions))
  } else {
    server = await createServer({ ...config, server: { host: '127.0.0.1', port: 0, watch: null } })
    await server.listen()
    const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
    assert.ok(executablePath, '需要本机 Chromium')
    browser = await chromium.launch({ executablePath, headless: true })
  }
  for (const width of [1440, 390]) {
    const context = app ? app.context() : await browser.newContext({ viewport: { width, height: 902 } })
    const page = app ? window : await context.newPage()
    if (app) await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setContentSize(width, 902), width)
    page.on('pageerror', error => { errors.push(error.message); console.error('页面错误', error.message) })
    await context.route('**/*', route => {
      const url = route.request().url()
      return /^https?:/.test(url) && !url.startsWith(server.resolvedUrls.local[0]) ? route.abort() : route.continue()
    })
    await page.goto(server.resolvedUrls.local[0] + 'test/session-controls-preview.html?background&scene=home&sidebar')
    if (width < 768) {
      await page.locator('.new-session-sidebar-toggle').click()
      await page.waitForFunction(() => document.querySelector('[data-mobile="true"]').getBoundingClientRect().x === 0)
    }
    const content = page.locator('.sidebar-content')
    try { await content.waitFor() } catch (error) {
      console.error('启动诊断', await page.evaluate(() => ({ text: document.body.innerText.slice(0, 1600), root: document.getElementById('root')?.innerHTML.slice(0, 1000) })))
      throw error
    }
    const toggle = page.locator('[data-context-project="history-project"]')
    const rows = page.locator('.sidebar-content [data-context-session]')
    const row = index => page.locator('[data-context-session="history-' + index + '"]')
    const configure = async (count, extra = {}) => {
      await page.evaluate(detail => {
        const content = document.querySelector('.sidebar-content')
        content.scrollTop = 0
        window.dispatchEvent(new CustomEvent('preview:sidebar-history', { detail }))
      }, { count, ...extra })
      await page.waitForFunction(count => document.documentElement.dataset.sidebarHistory === String(count) && document.querySelector('[data-context-project="history-project"]'), count)
    }
    const scroll = async ratio => {
      await content.evaluate((node, ratio) => { node.scrollTop = ratio * (node.scrollHeight - node.clientHeight) }, ratio)
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    }
    for (const count of [100, 1000, 5000]) {
      console.log('开始验收 ' + width + 'px / ' + count + ' 条历史')
      await configure(count)
      assert.equal(await rows.count(), 0, '收起项目不挂载历史行')
      const started = await page.evaluate(() => performance.now())
      await toggle.click()
      await row(0).waitFor()
      const elapsed = await page.evaluate(started => performance.now() - started, started)
      const mounted = await rows.count()
      assert.ok(mounted < 60, '挂载数量不随历史总数增长')
      assert.equal(await page.locator('.sidebar-list-clip[data-instant]').evaluate(node => getComputedStyle(node).transitionDuration), '0s')
      await scroll(1)
      await row(count - 1).waitFor()
      const last = await row(count - 1).boundingBox(), clip = await content.boundingBox()
      assert.ok(last.y + last.height <= clip.y + clip.height + 1, '最后一条实际可见')
      await scroll(0)
      await row(0).waitFor()
      await row(0).locator('a').click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] })
      await page.waitForFunction(() => document.querySelector('.sidebar-selection-count')?.textContent.includes('1'))
      await content.evaluate(node => { node.scrollTop = 2000 })
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      const target = count === 100 ? 70 : 65
      await row(target).locator('a').click({ modifiers: ['Shift'] })
      try {
        await page.waitForFunction(expected => document.querySelector('.sidebar-selection-count')?.textContent.includes(String(expected)), target, { timeout: 5000 })
      } catch (error) {
        console.error('选择诊断', await page.evaluate(() => ({ selected: document.querySelector('.sidebar-selection-count')?.textContent, rows: [...document.querySelectorAll('[data-selected]')].map(node => node.textContent), scroll: document.querySelector('.sidebar-content')?.scrollTop })))
        throw error
      }
      await page.locator('[aria-label="取消"]').last().click()
      await scroll(0)
      await row(0).locator('a').focus()
      await scroll(1)
      assert.equal(await page.evaluate(() => document.activeElement?.closest('[data-context-session]')?.dataset.contextSession), 'history-0', '滚动不卸载焦点')
      assert.ok(await rows.count() < 60)
      await row(0).locator('[data-sidebar="menu-action"]').focus()
      await page.keyboard.press('Tab')
      await page.waitForFunction(() => document.activeElement?.closest('[data-context-session]')?.dataset.contextSession === 'history-1')
      await toggle.click()
      await page.waitForFunction(() => document.querySelectorAll('.sidebar-content [data-context-session]').length === 0)
      assert.equal(await page.locator('.sidebar-list-clip').evaluate(node => node.getBoundingClientRect().height), 0)
      reports.push({ engine: legacy ? 'Electron 22' : 'Chromium', width, count, mounted, openMs: Math.round(elapsed) })
    }
    await configure(1000, { open: false, second: true })
    await page.locator('[data-context-session="second-0"]').waitFor()
    await toggle.click()
    await row(0).waitFor()
    await toggle.click()
    await page.locator('[data-context-session="second-0"]').waitFor()
    assert.ok(await rows.count() < 60, '前面的项目开合后，下一个长列表正确刷新窗口')
    await page.mouse.move(width - 1, 901)
    if (!app) await page.screenshot({ path: join(output, 'history-' + width + '.png') })
    if (!app) await context.close()
    else await context.unroute('**/*')
  }
  assert.deepEqual(errors, [], '无页面运行错误')
  writeFileSync(join(output, 'results.json'), JSON.stringify(reports, null, 2))
  console.log(JSON.stringify(reports, null, 2))
  console.log('验收记录：' + output)
} finally {
  await app?.close()
  await browser?.close()
  if (server?.close) await server.close()
  else if (server) await new Promise(resolve => server.httpServer.close(resolve))
}
