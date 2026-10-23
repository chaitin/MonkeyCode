/**
 * [INPUT]: 实际对话视频组件、生产 CSS、本机 Chromium 与 ffmpeg 本地生成的样本。
 * [OUTPUT]: 验证圆角菜单、图标下载、倍速/画中画、窄屏/全屏及从目录打开视频后返回暂停，并保存截图。
 * [POS]: 独立浏览器回归，不登录账号，不调用模型。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
const require = createRequire(import.meta.url)
const { createServer } = require('vite')
const { chromium } = require('playwright')
const web = fileURLToPath(new URL('../', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-video-menu-'))
const sample = join(output, 'sample.webm')
execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=24', '-t', '4', '-c:v', 'libvpx', '-b:v', '300k', '-an', sample])
const server = await createServer({ root: web, configFile: join(web, 'vite.config.ts'), cacheDir: join(output, 'vite-cache'), logLevel: 'error', server: { host: '127.0.0.1', port: 0 } })
let browser
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '没有可用的 Chromium')
  browser = await chromium.launch({ executablePath, headless: true })
  const page = await browser.newPage({ reducedMotion: 'reduce', acceptDownloads: true })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(() => {
    let pipElement = null
    Object.defineProperty(document, 'pictureInPictureEnabled', { configurable: true, value: true })
    Object.defineProperty(document, 'pictureInPictureElement', { configurable: true, get: () => pipElement })
    HTMLVideoElement.prototype.requestPictureInPicture = async function () {
      pipElement = this
      this.dataset.pipRequested = 'true'
      this.dispatchEvent(new Event('enterpictureinpicture'))
      return {}
    }
    document.exitPictureInPicture = async () => {
      const previous = pipElement
      pipElement = null
      previous?.dispatchEvent(new Event('leavepictureinpicture'))
    }
  })
  await page.route('**/test/generated-video.webm', route => route.fulfill({ contentType: 'video/webm', body: readFileSync(sample) }))
  await page.route('**/fonts/fonts.css', route => route.fulfill({ contentType: 'text/css', body: '' }))
  for (const theme of ['light', 'dark']) for (const width of [1000, 360]) {
    await page.setViewportSize({ width, height: 760 })
    await page.goto(new URL(`/test/tool-call-app-preview.html?scene=video&theme=${theme}`, server.resolvedUrls.local[0]).href)
    await page.locator('video').waitFor()
    await page.waitForFunction(() => document.querySelector('video')?.readyState >= 2)
    assert.equal(await page.locator('video').evaluate(video => video.controls), false)
    assert.equal(await page.locator('.message-video-download').textContent(), '')
    assert.equal(await page.locator('.message-video-download svg').count(), 1)
    const trigger = page.getByRole('button', { name: '更多视频操作', exact: true })
    await trigger.click()
    const menu = page.locator('.message-video-menu[data-open]').first()
    await menu.waitFor()
    assert.equal(await menu.evaluate(element => getComputedStyle(element).borderRadius), '12px')
    const box = await menu.boundingBox()
    assert.ok(box.x >= 0 && box.x + box.width <= width, '圆角菜单不能在窄窗越界')
    await page.screenshot({ path: join(output, `${theme}-${width}.png`) })
    await page.getByRole('menuitem', { name: /播放速度/ }).click()
    const rate = page.getByRole('menuitemradio', { name: '1.5×', exact: true })
    await rate.waitFor()
    await rate.click()
    assert.equal(await page.locator('video').evaluate(video => video.playbackRate), 1.5)
    await trigger.click()
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'hidden' })
    await trigger.waitFor({ state: 'visible' })
    assert.equal(await trigger.evaluate(element => document.activeElement === element), true, '关闭菜单后焦点返回入口')
  }
  // 使用无外部依赖的 PiP 替身核对实际菜单操作调用正确元素；解码仍使用上面的真实 WebM。
  const trigger = page.getByRole('button', { name: '更多视频操作', exact: true })
  await trigger.click()
  await page.getByRole('menuitem', { name: '画中画', exact: true }).click()
  assert.equal(await page.locator('video').getAttribute('data-pip-requested'), 'true')
  await trigger.click()
  await page.getByRole('menuitem', { name: '退出画中画', exact: true }).click()
  assert.equal(await page.evaluate(() => document.pictureInPictureElement), null)
  await page.getByRole('button', { name: '全屏播放', exact: true }).click()
  await page.waitForFunction(() => document.fullscreenElement?.classList.contains('message-video-picture'))
  await trigger.click()
  const fullscreenMenu = page.locator('.message-video-menu[data-open]').first()
  await fullscreenMenu.waitFor()
  assert.equal(await fullscreenMenu.evaluate(element => document.fullscreenElement.contains(element)), true)
  await page.screenshot({ path: join(output, 'fullscreen.png') })
  await page.keyboard.press('Escape')
  await page.evaluate(() => document.exitFullscreen())
  await trigger.click()
  // 菜单下载走当前宿主的原始文件保存；验收页隔离为浏览器下载。
  const download = page.waitForEvent('download')
  await page.getByRole('menuitem', { name: '下载视频', exact: true }).click()
  const saved = await download
  assert.equal(saved.suggestedFilename(), 'preview.webm')
  await saved.saveAs(join(output, 'downloaded.webm'))
  assert.deepEqual(readFileSync(join(output, 'downloaded.webm')), readFileSync(sample))
  for (const theme of ['light', 'dark']) for (const width of [1000, 360]) {
    await page.setViewportSize({ width, height: 760 })
    await page.goto(new URL(`/test/tool-call-app-preview.html?scene=file-video&theme=${theme}`, server.resolvedUrls.local[0]).href)
    await page.getByRole('button', { name: 'preview.webm', exact: true }).click()
    await page.locator('.workspace-video-preview video').waitFor()
    await page.waitForFunction(() => document.querySelector('video')?.readyState >= 2)
    assert.equal(await page.locator('.file-panel-notice').count(), 0)
    const video = await page.locator('video').elementHandle()
    await video.evaluate(element => { element.loop = true })
    await page.getByRole('button', { name: '播放视频', exact: true }).click()
    await page.waitForFunction(() => document.querySelector('video')?.paused === false)
    await page.getByRole('button', { name: '更多视频操作', exact: true }).click()
    const menu = page.locator('.message-video-menu[data-open]').first()
    await menu.waitFor()
    assert.equal(await menu.evaluate(element => getComputedStyle(element).borderRadius), '12px')
    const box = await menu.boundingBox()
    assert.ok(box.x >= 0 && box.x + box.width <= width)
    await page.screenshot({ path: join(output, `file-${theme}-${width}.png`) })
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: '返回所在目录', exact: true }).click()
    await page.getByRole('button', { name: 'preview.webm', exact: true }).waitFor()
    assert.equal(await video.evaluate(element => element.paused), true, '返回文件列表不能继续播放后台视频')
    await video.dispose()
  }
  assert.equal(errors.length, 0, errors.join('\n'))
  console.log(`视频菜单与文件直接播放验收通过，截图：${output}`)
} finally { await browser?.close(); await server.close() }
