/**
 * [INPUT]: 真实转录、播放器、生产样式与本机生成的视频样本，支持 Chromium 和 Electron 22。
 * [OUTPUT]: 验证宽窄主题布局、静态缩略图、点击/键盘切换、旧视频停止、生成完成与整轮选择保留。
 * [POS]: node apps/web/test/generated-video-gallery.browser.mjs [--electron22]；不调用模型，不代替 Win7 真机。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createReadStream, existsSync, mkdtempSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { build, createServer, preview } from 'vite'
import { buildWin7Css } from '../../../scripts/build-win7-css.mjs'
import { electronEnvironment } from '../../desktop/scripts/electron-environment.mjs'

const require = createRequire(import.meta.url)
const { chromium, _electron } = require('playwright')
const root = fileURLToPath(new URL('..', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'video-gallery-'))
const legacy = process.argv.includes('--electron22')
const samples = ['640x360', '360x640', '480x480'].map((size, index) => {
  const path = join(output, index + '.webm')
  execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=' + size + ':rate=12', '-t', '4', '-c:v', 'libvpx', '-b:v', '180k', '-an', path])
  return path
})
const media = server => { server.middlewares.use((request, response, next) => {
  const url = new URL(request.url, 'http://localhost')
  if (url.pathname !== '/test/gallery-sample.webm') { next(); return }
  const file = samples[Number(url.searchParams.get('index') ?? 0) % 3]
  response.setHeader('Content-Type', 'video/webm')
  response.setHeader('Content-Length', statSync(file).size)
  if (request.method === 'HEAD') response.end()
  else { const stream = createReadStream(file); stream.pipe(response); response.on('close', () => stream.destroy()) }
}) }
const config = {
  root, configFile: join(root, 'vite.config.ts'), logLevel: 'error', cacheDir: join(output, 'vite-cache'),
  plugins: [{ name: 'gallery-samples', configureServer: media, configurePreviewServer: media },
    ...(legacy ? [{ name: 'legacy-gallery', transform(code, id) {
      if (id === join(root, 'test/generated-video-gallery-preview.tsx')) return "import '../src/app/legacy';\n" + code
    } }] : [])],
}
let server, browser, app
const errors = []
try {
  if (legacy) {
    const outDir = join(output, 'dist-win7')
    await build({ ...config, mode: 'win7', build: { outDir, cssCodeSplit: false, reportCompressedSize: false, rollupOptions: { input: join(root, 'test/generated-video-gallery-preview.html') } } })
    await buildWin7Css(outDir, { reportFile: join(output, 'win7-css.json'), pages: ['test/generated-video-gallery-preview.html'] })
    server = await preview({ ...config, build: { outDir }, preview: { host: '127.0.0.1', port: 0 } })
    const main = join(output, 'electron22.cjs')
    writeFileSync(main, [
      "const { app, BrowserWindow } = require('electron');",
      "app.setPath('userData', " + JSON.stringify(join(output, 'profile')) + ");",
      "app.whenReady().then(() => { app.dock?.hide(); new BrowserWindow({ show: false, width: 1000, height: 900, useContentSize: true, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } }).loadURL('about:blank'); });",
    ].join('\n'))
    const load = createRequire(new URL('../../desktop-win7/package.json', import.meta.url))
    app = await _electron.launch({ executablePath: load('electron'), args: [main], env: electronEnvironment(), timeout: 30000 })
    const versions = await app.evaluate(() => ({ electron: process.versions.electron, chrome: process.versions.chrome }))
    assert.match(versions.electron, /^22\./)
    console.log(JSON.stringify(versions))
  } else {
    server = await createServer({ ...config, server: { host: '127.0.0.1', port: 0, watch: null } })
    await server.listen()
    const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
    assert.ok(executablePath, '需要本机浏览器')
    browser = await chromium.launch({ executablePath, headless: true })
  }
  for (const [width, dark] of [[1000, false], [390, true]]) {
    const page = app ? await app.firstWindow() : await browser.newPage({ viewport: { width, height: 900 } })
    if (app) await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setContentSize(width, 900), width)
    page.setDefaultTimeout(15000)
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(server.resolvedUrls.local[0] + 'test/generated-video-gallery-preview.html' + (dark ? '?dark' : ''))
    const gallery = page.locator('[data-media="video"]')
    const thumbs = gallery.locator('.message-generated-image-thumbnail')
    const main = gallery.locator('.message-generated-image-main')
    await gallery.scrollIntoViewIfNeeded()
    await page.waitForFunction(() => document.querySelector('.message-generated-image-main video')?.readyState >= 2)
    assert.equal(await gallery.count(), 1)
    assert.equal(await thumbs.count(), 14)
    await thumbs.first().locator('img').waitFor()
    const geometry = await gallery.evaluate(node => {
      const main = node.querySelector('.message-generated-image-main').getBoundingClientRect()
      const rail = node.querySelector('.message-generated-image-thumbnails')
      return { right: rail.getBoundingClientRect().left >= main.right, scroll: rail.scrollHeight > rail.clientHeight, width: document.documentElement.scrollWidth, viewport: innerWidth }
    })
    assert.ok(geometry.right && geometry.scroll)
    assert.ok(geometry.width <= geometry.viewport, '窄窗不横向溢出')
    const previous = await main.locator('video').elementHandle()
    await previous.evaluate(node => node.play())
    await thumbs.nth(1).click()
    await page.waitForFunction(() => document.querySelector('.message-generated-image-main video')?.src.includes('index=1'))
    assert.ok(await previous.evaluate(node => node.paused && !node.getAttribute('src')), '切换后旧视频不再播放或缓冲')
    assert.equal(await main.locator('video').evaluate(node => node.autoplay), false)
    await page.getByRole('textbox', { name: '消息输入框' }).fill('输入保留')
    await thumbs.first().focus()
    await page.keyboard.press('End')
    assert.equal(await thumbs.last().getAttribute('aria-pressed'), 'true')
    await thumbs.nth(12).click()
    assert.equal(await main.locator('[data-slot="image-generation"]').getAttribute('data-state'), 'generating')
    await page.getByRole('button', { name: '完成生成', exact: true }).click()
    await main.locator('video').waitFor()
    assert.equal(await thumbs.nth(12).getAttribute('aria-pressed'), 'true')
    await page.getByRole('button', { name: '追加文字收尾' }).click()
    assert.equal(await page.locator('[data-message-id="closing"] [data-media="video"]').count(), 1)
    assert.equal(await thumbs.nth(12).getAttribute('aria-pressed'), 'true')
    const identity = await gallery.elementHandle()
    await page.getByRole('button', { name: '结束回复', exact: true }).click()
    assert.equal(await page.locator('.completed-reply-history [data-media="video"]').count(), 0)
    const toggle = page.locator('[data-message-id="second"] .completed-reply-history > .execution-summary')
    await toggle.click()
    await toggle.click()
    assert.ok(await identity.evaluate(node => node === document.querySelector('[data-media="video"]')))
    assert.equal(await page.getByRole('textbox', { name: '消息输入框' }).inputValue(), '输入保留')
    await page.screenshot({ path: join(output, (legacy ? 'electron22-' : 'chromium-') + width + '.png') })
    await page.getByRole('button', { name: '切换单视频', exact: true }).click()
    assert.equal(await gallery.getAttribute('data-gallery'), null)
    assert.equal(await gallery.locator('.message-video').count(), 1)
    if (!app) await page.close()
  }
  assert.deepEqual(errors, [])
  console.log('多视频浏览器验收通过，截图目录 ' + output)
} finally {
  await app?.close()
  await browser?.close()
  await server?.close()
}
