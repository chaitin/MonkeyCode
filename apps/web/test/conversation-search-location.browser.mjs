/**
 * [INPUT]: 真实搜索定位夹具与 Chromium 或 Electron 22。
 * [OUTPUT]: 验证单工具合并标题、导航标题、同词五条结果连续循环与窄屏起点浮层避让，以及长列表内外层滚动、开合动画和视口扩高落地后的命中可见性。
 * [POS]: node apps/web/test/conversation-search-location.browser.mjs [--electron22]；不访问真实账号或模型。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { build, createServer, preview } from 'vite'
import { buildWin7Css } from '../../../scripts/build-win7-css.mjs'
import { electronEnvironment } from '../../desktop/scripts/electron-environment.mjs'

const { chromium, _electron } = createRequire(import.meta.url)('playwright')
const root = fileURLToPath(new URL('..', import.meta.url))
const temporary = mkdtempSync(join(tmpdir(), 'monkeyai-search-location-'))
const legacy = process.argv.includes('--electron22')
const config = { root, configFile: join(root, 'vite.config.ts'), logLevel: 'error' }
let server, browser, app, window
const errors = []
const visibleMatch = query => {
  const range = [...(CSS.highlights.get('conversation-search') ?? [])][0]
  if (!range?.startContainer.isConnected || range.toString() !== query) return false
  const row = document.querySelector('[data-message-id="target"]')
  if (row.getAnimations({ subtree: true }).some(animation => 'transitionProperty' in animation && ['height', 'grid-template-rows'].includes(animation.transitionProperty) && animation.playState === 'running')) return false
  const rect = range.getBoundingClientRect()
  const viewport = document.querySelector('.chat-scroll').getBoundingClientRect()
  const panel = document.querySelector('.conversation-search').getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0 || rect.top < viewport.top || rect.bottom > viewport.bottom) return false
  if (rect.right > panel.left && rect.left < panel.right && rect.bottom > panel.top && rect.top < panel.bottom) return false
  for (let node = range.startContainer.parentElement; node; node = node.parentElement) {
    if (!node.matches('.execution-viewport[data-active]')) continue
    const bounds = node.getBoundingClientRect()
    if (rect.top < bounds.top - 1 || rect.bottom > bounds.bottom + 1) return false
  }
  return true
}
async function choose(page, query) {
  const input = page.getByRole('textbox', { name: '搜索当前对话' })
  await input.fill(query)
  await page.waitForFunction(query => document.querySelectorAll('.conversation-search-result').length === 1 && document.querySelector('.conversation-search-excerpt mark')?.textContent === query, query)
  await input.press('Enter')
  try {
    await page.waitForFunction(visibleMatch, query)
  } catch (error) {
    console.log('定位失败诊断', query, JSON.stringify(await page.evaluate(() => ({
      text: document.querySelector('.conversation-search')?.textContent,
      outer: { bounds: document.querySelector('.chat-scroll').getBoundingClientRect().toJSON(), top: document.querySelector('.chat-scroll').scrollTop, height: document.querySelector('.chat-scroll').scrollHeight },
      panel: document.querySelector('.conversation-search').getBoundingClientRect().toJSON(),
      ranges: [...(CSS.highlights.get('conversation-search') ?? [])].map(range => ({ text: range.toString(), bounds: range.getBoundingClientRect().toJSON() })),
      labels: [...document.querySelectorAll('[data-search-tool-label]')].map(node => ({ id: node.dataset.searchToolLabel, text: node.textContent })),
      inner: [...document.querySelectorAll('.execution-viewport[data-active]')].map(node => ({ bounds: node.getBoundingClientRect().toJSON(), top: node.scrollTop, height: node.scrollHeight })),
    }))))
    throw error
  }
  await page.evaluate(async () => {
    for (let frame = 0; frame < 12; frame++) await new Promise(resolve => requestAnimationFrame(resolve))
  })
  assert.ok(await page.evaluate(visibleMatch, query), '动画结束后命中仍须在内外阅读区可见：' + query)
}
try {
  if (legacy) {
    const outDir = join(temporary, 'dist-win7')
    await build({ ...config, mode: 'win7', build: { outDir, cssCodeSplit: false, reportCompressedSize: false, rollupOptions: { input: join(root, 'test/conversation-search-location-preview.html') } } })
    await buildWin7Css(outDir, { reportFile: join(temporary, 'win7-css.json'), pages: ['test/conversation-search-location-preview.html'] })
    server = await preview({ ...config, build: { outDir }, preview: { host: '127.0.0.1', port: 0 } })
    const main = join(temporary, 'electron22.cjs')
    writeFileSync(main, [
      "const { app, BrowserWindow } = require('electron');",
      "app.setPath('userData', " + JSON.stringify(join(temporary, 'profile')) + ");",
      "app.whenReady().then(() => { app.dock?.hide(); new BrowserWindow({ show: false, width: 1180, height: 800, useContentSize: true, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } }).loadURL('about:blank'); });",
    ].join('\n'))
    const load = createRequire(new URL('../../desktop-win7/package.json', import.meta.url))
    app = await _electron.launch({ executablePath: load('electron'), args: [main], env: electronEnvironment(), timeout: 30000 })
    window = await app.firstWindow()
    const versions = await app.evaluate(() => ({ electron: process.versions.electron, chrome: process.versions.chrome }))
    assert.match(versions.electron, /^22\./)
    assert.match(versions.chrome, /^108\./)
    console.log(versions)
  } else {
    server = await createServer({ ...config, cacheDir: join(temporary, 'vite-cache'), server: { host: '127.0.0.1', port: 0 } })
    await server.listen()
    const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
    assert.ok(executablePath, '需要本机 Chromium')
    browser = await chromium.launch({ executablePath, headless: true })
  }
  for (const width of [1180, 420]) for (const reducedMotion of ['no-preference', 'reduce']) {
    const page = app ? window : await browser.newPage({ viewport: { width, height: 800 } })
    page.setDefaultTimeout(15000)
    const onError = error => errors.push(error.message)
    page.on('pageerror', onError)
    if (app) await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setContentSize(width, 800), width)
    await page.emulateMedia({ reducedMotion })
    for (const scene of ['single', 'five', 'active']) {
      await page.goto(server.resolvedUrls.local[0] + 'test/conversation-search-location-preview.html?scene=' + scene)
      await page.waitForFunction(() => document.querySelector('[data-transcript-revealed="true"]'))
      if (scene === 'active') await page.waitForFunction(() => document.querySelector('.execution-viewport[data-active]')?.scrollTop > 400)
      await page.getByRole('button', { name: '搜索当前对话', exact: true }).click()
      await page.getByRole('textbox', { name: '搜索当前对话' }).waitFor()
      if (scene === 'single') {
        await choose(page, '使用技能')
        const label = page.locator('[data-search-tool-label="skill-child"]')
        assert.equal(await label.textContent(), '使用技能')
        await choose(page, '读取文件')
        assert.equal(await label.count(), 1, '换词不能移除已揭示的子工具标题与记录')
        assert.equal(await page.locator('[data-search-tool-label="read-child"]').textContent(), '读取文件')
        await page.locator('[data-search-tool-label="read-child"]').click()
        await page.waitForFunction(() => document.querySelector('[data-search-tool-label="read-child"]')?.closest('[data-slot="collapsible-trigger"]')?.getAttribute('aria-expanded') === 'false')
        await choose(page, '读取文件')
      } else if (scene === 'five') {
        const input = page.getByRole('textbox', { name: '搜索当前对话' })
        await input.fill('使用技能')
        await page.waitForFunction(() => document.querySelectorAll('.conversation-search-result').length === 5)
        const next = page.getByRole('button', { name: '下一处（Enter）', exact: true })
        for (let index = 0; index < 12; index++) {
          if (index % 2) await input.press('Enter')
          else await next.click()
          await page.waitForFunction(expected => {
            const range = [...(CSS.highlights.get('conversation-search') ?? [])][0]
            return range?.startContainer.parentElement.closest('[data-search-tool-label]')?.dataset.searchToolLabel === 'five-' + expected
          }, index % 5)
          try {
            await page.waitForFunction(visibleMatch, '使用技能')
          } catch (error) {
            console.log('五条循环定位诊断', index, JSON.stringify(await page.evaluate(() => ({
              range: [...(CSS.highlights.get('conversation-search') ?? [])].map(range => ({ text: range.toString(), bounds: range.getBoundingClientRect().toJSON() })),
              viewport: document.querySelector('.chat-scroll').getBoundingClientRect().toJSON(),
              scrollTop: document.querySelector('.chat-scroll').scrollTop,
              panel: document.querySelector('.conversation-search').getBoundingClientRect().toJSON(),
            }))))
            throw error
          }
          assert.match(await page.locator('.conversation-search-status').textContent(), new RegExp('第 ' + (index % 5 + 1) + ' / 5 处'))
        }
      } else {
        for (const query of ['活动早段命中', '使用技能', '活动尾段命中', '活动早段命中', '活动尾段命中', '活动早段命中']) await choose(page, query)
      }
      await page.keyboard.press('Escape')
      assert.equal(await page.evaluate(() => CSS.highlights.has('conversation-search')), false)
      console.log((legacy ? 'Electron 22' : 'Chromium') + ' 定位通过：' + width + 'px ' + reducedMotion + ' ' + scene)
    }
    page.off('pageerror', onError)
    if (!app) await page.close()
  }
  assert.deepEqual(errors, [])
} catch (error) {
  console.log('浏览器页面错误', errors)
  throw error
} finally {
  await browser?.close()
  await app?.close()
  await server?.close()
}
