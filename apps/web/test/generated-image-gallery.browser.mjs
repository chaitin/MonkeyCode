/**
 * [INPUT]: 真实转录、图片组、隔离历史状态与文件结果及生产样式，支持 Chromium 和 Electron 22。
 * [OUTPUT]: 验证默认与手动主图在补早页、跨消息、分页卸载恢复后保留，折叠前后 DOM 身份，以及主图、缩略图、键盘、滚动、放大、输入和完成态无重影。
 * [POS]: node apps/web/test/generated-image-gallery.browser.mjs [--electron22]；不连接账号，不代替 Win7 真机。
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
const output = mkdtempSync(join(tmpdir(), 'generated-image-gallery-'))
const legacy = process.argv.includes('--electron22')
const config = {
  root, configFile: join(root, 'vite.config.ts'), logLevel: 'error', cacheDir: join(output, 'vite-cache'),
  plugins: legacy ? [{ name: 'gallery-legacy', transform(code, id) {
    if (id === join(root, 'test/generated-image-gallery-preview.tsx')) return "import '../src/app/legacy';\n" + code
  } }] : [],
}
let server, browser, app, window
const errors = []
try {
  if (legacy) {
    const outDir = join(output, 'dist-win7')
    await build({ ...config, mode: 'win7', build: { outDir, cssCodeSplit: false, reportCompressedSize: false, rollupOptions: { input: join(root, 'test/generated-image-gallery-preview.html') } } })
    await buildWin7Css(outDir, { reportFile: join(output, 'win7-css.json'), pages: ['test/generated-image-gallery-preview.html'] })
    server = await preview({ ...config, build: { outDir }, preview: { host: '127.0.0.1', port: 0 } })
    const main = join(output, 'electron22.cjs')
    writeFileSync(main, [
      "const { app, BrowserWindow } = require('electron');",
      "app.setPath('userData', " + JSON.stringify(join(output, 'profile')) + ");",
      "app.whenReady().then(() => { app.dock?.hide(); new BrowserWindow({ show: false, width: 1000, height: 900, useContentSize: true, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } }).loadURL('about:blank'); });",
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
    assert.ok(executablePath, '需要现有本机 Chromium')
    browser = await chromium.launch({ executablePath, headless: true })
  }
  for (const [width, dark] of [[1000, false], [390, true]]) {
    const context = app ? app.context() : await browser.newContext({ viewport: { width, height: 900 } })
    const page = app ? window : await context.newPage()
    if (app) await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setContentSize(width, 900), width)
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(server.resolvedUrls.local[0] + 'test/generated-image-gallery-preview.html' + (dark ? '?dark' : ''))
    const main = page.locator('.message-generated-image-main')
    const thumbs = page.locator('.message-generated-image-thumbnail')
    const rail = page.locator('.message-generated-image-thumbnails')
    await page.locator('.message-generated-images').scrollIntoViewIfNeeded()
    await page.waitForFunction(() => document.querySelector('.message-generated-image-open img')?.naturalWidth > 0)
    assert.equal(await page.locator('.message-generated-images').count(), 1, '跨文字和执行段仍只有一个组件')
    assert.equal(await thumbs.count(), 14)
    assert.equal(await page.locator('.message-generated-image-open').count(), 1)
    const layout = await page.evaluate(() => {
      const gallery = document.querySelector('[data-gallery]').getBoundingClientRect()
      const main = document.querySelector('.message-generated-image-main').getBoundingClientRect()
      const rail = document.querySelector('.message-generated-image-thumbnails')
      const bounds = rail.getBoundingClientRect()
      const thumb = rail.querySelector('button').getBoundingClientRect()
      return { gallery: gallery.toJSON(), main: main.toJSON(), rail: bounds.toJSON(), thumb: thumb.toJSON(), overflow: rail.scrollHeight > rail.clientHeight, bodyWidth: document.documentElement.scrollWidth, viewport: innerWidth }
    })
    assert.ok(layout.rail.x > layout.main.x + layout.main.width, '缩略图在主图右边')
    assert.ok(layout.gallery.width <= width - 48 + 1, '窄窗不横向溢出')
    assert.ok(layout.bodyWidth <= layout.viewport, '页面不横向溢出')
    assert.ok(layout.overflow, '缩略图单独限高滚动')
    assert.ok(layout.thumb.height >= 44 && layout.thumb.height <= 64, '缩略图不被原图尺寸撑高')
    assert.ok(await thumbs.evaluateAll(nodes => nodes.every(node => node.getBoundingClientRect().height <= 64)), '竖图缩略图也不被原图尺寸撑高')
    assert.ok(Math.abs(layout.main.width - (await main.locator('[role="img"]').boundingBox()).height) <= 1, '主图区为稳定方形')
    await page.waitForFunction(() => {
      const media = document.querySelector('.message-generated-image-main [data-image-media]')
      return media && getComputedStyle(media).opacity === '1' && !document.querySelector('.message-generated-image-main canvas')
    })
    await page.screenshot({ path: join(output, (legacy ? 'electron22-' : 'chromium-') + width + '.png') })
    await thumbs.nth(1).click()
    await page.waitForFunction(() => document.querySelector('.message-generated-image-open img')?.alt === '示例图片 2')
    assert.equal(await thumbs.nth(1).getAttribute('aria-pressed'), 'true')
    await main.locator('.message-generated-image-open').click()
    await page.getByRole('dialog').waitFor()
    await page.keyboard.press('Escape')
    await page.getByRole('dialog').waitFor({ state: 'hidden' })
    const initialGallery = await page.locator('.message-generated-images').elementHandle()
    await page.getByRole('button', { name: '追加一张图' }).click()
    assert.equal(await thumbs.count(), 15)
    assert.equal(await page.locator('.message-generated-images').count(), 1)
    assert.equal(await thumbs.nth(1).getAttribute('aria-pressed'), 'true', '跨执行段追加图片不重置选择')
    await page.getByRole('button', { name: '结束回复' }).click()
    assert.equal(await page.locator('.completed-reply-history .message-generated-images').count(), 0)
    assert.ok(await initialGallery.evaluate(node => node === document.querySelector('.message-generated-images')), '结束回复不重建组件')
    assert.equal(await thumbs.nth(1).getAttribute('aria-pressed'), 'true')
    await page.getByRole('textbox', { name: '消息输入框' }).fill('检查输入保留')
    await thumbs.first().focus()
    await page.keyboard.press('End')
    assert.equal(await thumbs.last().getAttribute('aria-pressed'), 'true')
    assert.ok(await rail.evaluate(node => node.scrollTop > 0))
    await page.keyboard.press('Home')
    await page.waitForFunction(() => document.querySelector('.message-generated-image-open img')?.alt === '示例图片 1')
    await rail.hover()
    await page.mouse.wheel(0, 180)
    await page.waitForFunction(() => document.querySelector('.message-generated-image-thumbnails').scrollTop > 0)
    assert.equal(await thumbs.first().getAttribute('aria-pressed'), 'true', '滚动缩略图不自动切换主图')
    await thumbs.nth(12).click()
    assert.equal(await main.locator('[data-slot="image-generation"]').getAttribute('data-state'), 'generating')
    await page.getByRole('button', { name: '完成生成' }).click()
    await page.waitForFunction(() => document.querySelector('.message-generated-image-open img')?.alt === '示例图片 13')
    try {
      await page.waitForFunction(() => {
        const media = document.querySelector('.message-generated-image-main [data-image-media]')
        return media && getComputedStyle(media).filter === 'none' && getComputedStyle(media).transform === 'none'
      }, null, { timeout: 5000 })
    } catch (error) {
      console.error('完成态样式诊断', await main.evaluate(node => {
        const media = node.querySelector('[data-image-media]')
        return { state: node.querySelector('[data-state]')?.getAttribute('data-state'), inline: media?.getAttribute('style'), filter: media && getComputedStyle(media).filter, transform: media && getComputedStyle(media).transform }
      }))
      throw error
    }
    assert.equal(await page.getByRole('textbox', { name: '消息输入框' }).inputValue(), '检查输入保留')
    await page.getByRole('button', { name: '切换单图与多图' }).click()
    assert.equal(await thumbs.count(), 0)
    assert.equal(await page.locator('[data-gallery]').count(), 0)
    await page.mouse.move(width - 10, 500)
    await page.mouse.wheel(0, 300)
    await page.waitForFunction(() => scrollY > 0)
    await page.goto(server.resolvedUrls.local[0] + 'test/generated-image-gallery-preview.html?transcript' + (dark ? '&dark' : ''))
    await page.locator('[data-transcript-revealed="true"]').waitFor()
    const galleryIn = id => page.locator('[data-message-id="' + id + '"] .message-generated-images')
    const expectPicture = alt => page.waitForFunction(alt => {
      const image = document.querySelector('.message-generated-image-open img')
      return image?.alt === alt && image.naturalWidth > 0
    }, alt)
    await expectPicture('示例图片 2')
    assert.equal(await galleryIn('later').count(), 1)
    assert.equal(await thumbs.count(), 0, '单图也记录默认选择')
    const laterGallery = await galleryIn('later').elementHandle()
    await page.getByRole('button', { name: '补载更早历史' }).click()
    await expectPicture('示例图片 2')
    assert.equal(await thumbs.count(), 2)
    assert.ok(await laterGallery.evaluate(node => node === document.querySelector('[data-message-id="later"] .message-generated-images')), '补早页保持末尾组件身份')
    assert.equal(await thumbs.nth(1).getAttribute('aria-pressed'), 'true', '补早页不抢走默认主图')

    await page.getByRole('button', { name: '追加助手分段' }).click()
    await expectPicture('示例图片 2')
    assert.equal(await galleryIn('later').count(), 0)
    assert.equal(await galleryIn('continued').count(), 1)
    assert.equal(await thumbs.count(), 3)
    assert.equal(await laterGallery.evaluate(node => node.isConnected), false, '跨消息移动确实重挂了组件')
    assert.equal(await thumbs.nth(1).getAttribute('aria-pressed'), 'true', '默认选择在重挂后保留')
    await page.getByRole('button', { name: '追加文字收尾' }).click()
    await expectPicture('示例图片 2')
    assert.equal(await galleryIn('continued').count(), 0)
    assert.equal(await galleryIn('closing').count(), 1, '无图片的收尾消息也承载整轮图片')
    await page.getByRole('button', { name: '加入系统提醒' }).click()
    assert.equal(await page.locator('[data-message-id="notice"][data-role="system"]').count(), 1)
    assert.equal(await galleryIn('notice').count(), 0)
    assert.equal(await galleryIn('closing').count(), 1, '系统提醒不抢占末尾图片组')

    await thumbs.nth(2).click()
    await expectPicture('示例图片 3')
    await page.getByRole('textbox', { name: '历史验收输入框' }).fill('历史切换不清空输入')
    await page.getByRole('button', { name: '移出本轮历史' }).click()
    await expectPicture('示例图片 4')
    assert.equal(await galleryIn('closing').count(), 0)
    assert.equal(await galleryIn('other').count(), 1, '其他轮次保持独立')
    await page.getByRole('button', { name: '恢复本轮历史' }).click()
    await expectPicture('示例图片 3')
    assert.equal(await thumbs.nth(2).getAttribute('aria-pressed'), 'true', '整轮移出后恢复已选图片')
    const closingGallery = await galleryIn('closing').elementHandle()
    await page.getByRole('button', { name: '结束整轮回复' }).click()
    assert.ok(await closingGallery.evaluate(node => node === document.querySelector('[data-message-id="closing"] .message-generated-images')), '结束前后保留实际 DOM')
    assert.equal(await page.locator('.completed-reply-history .message-generated-images').count(), 0)
    const historyToggle = page.locator('.completed-reply-history > .execution-summary').first()
    await historyToggle.click()
    assert.equal(await historyToggle.getAttribute('aria-expanded'), 'true')
    await historyToggle.click()
    assert.equal(await historyToggle.getAttribute('aria-expanded'), 'false')
    assert.ok(await closingGallery.evaluate(node => node === document.querySelector('[data-message-id="closing"] .message-generated-images')), '开合过程不重建图片组')
    await expectPicture('示例图片 3')
    assert.equal(await page.locator('.message-generated-images').count(), 1)
    assert.equal(await page.getByRole('textbox', { name: '历史验收输入框' }).inputValue(), '历史切换不清空输入')
    await galleryIn('closing').scrollIntoViewIfNeeded()
    await page.screenshot({ path: join(output, (legacy ? 'electron22-transcript-' : 'chromium-transcript-') + width + '.png') })
    if (!app) await context.close()
    console.log('通过 ' + width + 'px ' + (dark ? '深色' : '浅色') + ' 多图交互验收')
  }
  assert.deepEqual(errors, [])
  console.log('截图与兼容报告：' + output)
} finally {
  await app?.close()
  await browser?.close()
  await server?.close()
}
