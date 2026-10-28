/**
 * [INPUT]: 实际对话/文件视频组件、生产 CSS、Chromium 与经真实 HTTP 提供的 ffmpeg 样本。
 * [OUTPUT]: 验证播放中结果补全和自动预览均不中断、横竖方视频比例、文件预览宽高适配、元数据纠正、圆角菜单、下载、倍速/画中画、窄屏/全屏与返回暂停，并保存截图。
 * [POS]: 独立浏览器回归，不登录账号，不调用模型。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createReadStream, existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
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
const samples = { landscape: sample, portrait: join(output, 'portrait.webm'), square: join(output, 'square.webm'), ...(process.env.VIDEO_PLAYBACK_SAMPLE ? { original: process.env.VIDEO_PLAYBACK_SAMPLE } : {}) }
for (const [shape, size] of Object.entries({ landscape: '640x360', portrait: '360x640', square: '480x480' })) {
  execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=24`, '-t', '4', '-c:v', 'libvpx', '-b:v', '300k', '-an', samples[shape]])
}
const server = await createServer({ root: web, configFile: join(web, 'vite.config.ts'), cacheDir: join(output, 'node_modules/.vite'), logLevel: 'error', optimizeDeps: { entries: ['test/tool-call-app-preview.html'] }, server: { host: '127.0.0.1', port: 0 }, plugins: [{ name: 'real-video-sample', configureServer(vite) {
  vite.middlewares.use((request, response, next) => {
    const url = new URL(request.url, 'http://test.local')
    if (url.pathname !== '/test/generated-video.webm') { next(); return }
    const sample = samples[url.searchParams.get('shape')] ?? samples.landscape
    response.setHeader('Content-Type', sample.endsWith('.mp4') ? 'video/mp4' : 'video/webm'); response.setHeader('Content-Length', statSync(sample).size)
    if (request.method === 'HEAD') response.end()
    else { const stream = createReadStream(sample); stream.pipe(response); response.on('close', () => stream.destroy()) }
  })
} }] })
let browser
try {
  console.log('视频菜单验收服务配置完成')
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '没有可用的 Chromium')
  console.log('启动视频菜单验收浏览器')
  browser = await chromium.launch({ executablePath, headless: true })
  const page = await browser.newPage({ reducedMotion: 'reduce', acceptDownloads: true })
  page.setDefaultTimeout(15_000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(() => {
    window.__videoDiagnostics = []
    const pause = HTMLMediaElement.prototype.pause
    HTMLMediaElement.prototype.pause = function () {
      window.__videoDiagnostics.push({ event: 'pause()', time: this.currentTime, source: this.currentSrc, stack: new Error().stack })
      return pause.call(this)
    }
    for (const name of ['play', 'playing', 'pause', 'ended', 'waiting', 'emptied', 'error']) document.addEventListener(name, event => {
      if (event.target instanceof HTMLMediaElement) window.__videoDiagnostics.push({ event: name, time: event.target.currentTime, source: event.target.currentSrc })
    }, true)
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
  await page.route('**/fonts/fonts.css', route => route.fulfill({ contentType: 'text/css', body: '' }))
  for (const theme of ['light', 'dark']) for (const width of [1000, 360]) {
    await page.setViewportSize({ width, height: 760 })
    console.log('打开视频菜单场景', theme, width)
    await page.goto(new URL(`/test/tool-call-app-preview.html?scene=video&theme=${theme}`, server.resolvedUrls.local[0]).href)
    try { await page.locator('video').waitFor() }
    catch (error) {
      console.error('播放器未出现', errors, await page.locator('body').innerText())
      await page.screenshot({ path: join(output, 'player-missing.png') })
      throw error
    }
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
  for (const theme of ['light', 'dark']) for (const width of [1000, 360]) for (const shape of ['landscape', 'square', 'portrait']) {
    await page.setViewportSize({ width, height: 900 })
    console.log('验证视频比例', theme, width, shape)
    await page.goto(new URL(`/test/tool-call-app-preview.html?scene=video&theme=${theme}&videoShape=${shape}`, server.resolvedUrls.local[0]).href)
    await page.waitForFunction(() => document.querySelector('video')?.readyState >= 2)
    const geometry = await page.locator('.message-video').evaluate(card => {
      const picture = card.querySelector('.message-video-picture').getBoundingClientRect()
      const video = card.querySelector('video')
      const frame = video.getBoundingClientRect()
      return { width: card.clientWidth, picture: { width: picture.width, height: picture.height }, frame: { x: frame.x - picture.x, y: frame.y - picture.y, width: frame.width, height: frame.height }, ratio: video.videoWidth / video.videoHeight }
    })
    assert.ok(Math.abs(geometry.width - geometry.picture.width) <= 1, JSON.stringify(geometry))
    assert.ok(Math.abs(geometry.picture.width / geometry.picture.height - geometry.ratio) < .005, JSON.stringify(geometry))
    assert.ok(geometry.picture.height <= 420.1, '不能仅裁掉竖屏高度而保留宽外框')
    assert.ok(Math.abs(geometry.frame.width - geometry.picture.width) < 1 && Math.abs(geometry.frame.height - geometry.picture.height) < 1, JSON.stringify(geometry))
    assert.ok(Math.abs(geometry.frame.x) < 1 && Math.abs(geometry.frame.y) < 1, JSON.stringify(geometry))
    const controls = page.locator('.video-playback-controls')
    await controls.scrollIntoViewIfNeeded()
    for (const element of await controls.locator('button, input').all()) {
      assert.equal(await element.evaluate(control => { const box = control.getBoundingClientRect(); const parent = control.closest('.message-video-picture').getBoundingClientRect(); return box.left >= parent.left && box.right <= parent.right + 1 }), true, '缩窄后的竖屏卡片不能裁掉播放控件')
    }
    await page.getByRole('button', { name: '播放视频', exact: true }).click()
    await page.waitForFunction(() => document.querySelector('video')?.paused === false)
    await page.getByRole('button', { name: '暂停视频', exact: true }).click()
    await page.screenshot({ path: join(output, `${shape}-${theme}-${width}.png`) })
  }
  for (const shape of ['portrait', ...(samples.original ? ['original', 'original', 'original'] : [])]) {
    console.log('验证完整播放及自动预览隔离', shape)
    await page.setViewportSize({ width: 1000, height: 900 })
    await page.goto(new URL('/test/tool-call-app-preview.html?scene=video&videoShape=' + shape, server.resolvedUrls.local[0]).href)
    try {
      await page.waitForFunction(() => document.querySelector('video')?.readyState >= 2)
      await page.getByRole('button', { name: '播放视频', exact: true }).click()
      await page.waitForFunction(() => document.querySelector('video')?.currentTime >= 1)
    }
    catch (error) {
      console.error('完整播放失败', await page.evaluate(() => ({ events: window.__videoDiagnostics, visibility: document.visibilityState, focus: document.hasFocus(), activation: navigator.userActivation.hasBeenActive })), await page.locator('.message-video').evaluate(card => { const video = card.querySelector('video'); return { text: card.textContent, source: video?.src, readyState: video?.readyState, networkState: video?.networkState, error: video?.error && { code: video.error.code, message: video.error.message }, supported: document.createElement('video').canPlayType('video/mp4; codecs="avc1.64001f, mp4a.40.2"') } }))
      throw error
    }
    const playingVideo = await page.locator('.message-video video').elementHandle()
    const beforeUpdate = await playingVideo.evaluate(video => ({ time: video.currentTime, muted: video.muted }))
    await page.getByRole('button', { name: '补全视频结果', exact: true }).click()
    assert.equal(await playingVideo.evaluate(video => video === document.querySelector('.message-video video')), true, '结果补全不得重建播放器')
    assert.equal(await playingVideo.evaluate(video => video.paused), false, '结果补全不能暂停视频')
    assert.equal(await playingVideo.evaluate(video => video.muted), beforeUpdate.muted)
    assert.ok(await playingVideo.evaluate((video, time) => video.currentTime >= time, beforeUpdate.time), '结果补全不能重置进度')
    await playingVideo.dispose()
    const result = await page.locator('.message-video video').evaluate(video => new Promise((resolve, reject) => {
      const preview = document.createElement('video')
      preview.src = '/test/generated-video.webm?shape=square'
      preview.muted = true; preview.autoplay = true; preview.loop = true
      preview.setAttribute('aria-hidden', 'true')
      preview.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;pointer-events:none'
      const timer = setTimeout(() => finish(new Error('视频未在时限内完整播放')), (video.duration + 10) * 1000)
      const finish = error => {
        clearTimeout(timer); video.removeEventListener('pause', paused); video.removeEventListener('ended', ended)
        preview.pause(); preview.remove()
        if (error) reject(error)
        else resolve({ time: video.currentTime, duration: video.duration, ended: video.ended })
      }
      const paused = () => { if (!video.ended) finish(new Error('视频在 ' + video.currentTime + ' 秒被提前暂停')) }
      const ended = () => finish()
      video.addEventListener('pause', paused); video.addEventListener('ended', ended)
      document.body.append(preview)
      void preview.play().catch(finish)
    }))
    assert.equal(result.ended, true)
    assert.ok(Math.abs(result.time - result.duration) < .1, JSON.stringify(result))
    console.log('完整播放通过', shape, result)
  }
  for (const metadata of ['missing', 'wrong']) {
    await page.goto(new URL(`/test/tool-call-app-preview.html?scene=video&videoShape=portrait&videoMetadata=${metadata}`, server.resolvedUrls.local[0]).href)
    await page.waitForFunction(() => document.querySelector('.message-video')?.style.getPropertyValue('--message-video-aspect') === '0.5625')
    assert.ok((await page.locator('.message-video').boundingBox()).width < 240, '缺失或错误元数据不能让竖屏外框保持横屏宽度')
  }
  await page.goto(new URL('/test/tool-call-app-preview.html?scene=video', server.resolvedUrls.local[0]).href)
  await page.waitForFunction(() => document.querySelector('video')?.readyState >= 2)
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
  console.log('验证视频菜单原文件下载')
  const download = page.waitForEvent('download')
  await page.getByRole('menuitem', { name: '下载视频', exact: true }).click()
  console.log('下载菜单点击完成')
  const saved = await download
  console.log('收到浏览器下载事件', saved.suggestedFilename())
  assert.equal(saved.suggestedFilename(), 'preview.webm')
  await saved.saveAs(join(output, 'downloaded.webm'))
  console.log('菜单原文件保存完成')
  const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex')
  assert.equal(hash(join(output, 'downloaded.webm')), hash(sample), '下载必须是原始视频，不能是网页回退内容')
  for (const theme of ['light', 'dark']) for (const [width, height] of [[1000, 900], [360, 760], [1000, 420]]) for (const shape of ['landscape', 'square', 'portrait']) {
    await page.setViewportSize({ width, height })
    console.log('打开文件视频场景', theme, width, height, shape)
    await page.goto(new URL(`/test/tool-call-app-preview.html?scene=file-video&theme=${theme}&videoShape=${shape}`, server.resolvedUrls.local[0]).href)
    await page.getByRole('button', { name: 'preview.webm', exact: true }).click()
    await page.locator('.workspace-video-preview video').waitFor()
    await page.waitForFunction(() => document.querySelector('video')?.readyState >= 2)
    assert.equal(await page.locator('.file-panel-notice').count(), 0)
    await page.getByRole('region', { name: '视频文件查看区', exact: true }).evaluate(region => { region.style.height = `${window.innerHeight - region.getBoundingClientRect().top - 16}px` })
    const geometry = await page.locator('.file-panel-video').evaluate(body => {
      const card = body.querySelector('.workspace-video-preview')
      const picture = card.querySelector('.message-video-picture').getBoundingClientRect()
      const video = card.querySelector('video')
      const frame = video.getBoundingClientRect()
      const actions = card.querySelector('.message-video-actions').getBoundingClientRect()
      const box = body.getBoundingClientRect()
      const style = getComputedStyle(body)
      return { availableWidth: body.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight), cardWidth: card.getBoundingClientRect().width, picture: { x: picture.x, y: picture.y, width: picture.width, height: picture.height }, frame: { x: frame.x, y: frame.y, width: frame.width, height: frame.height }, fit: getComputedStyle(video).objectFit, actionsBottom: actions.bottom, bodyBottom: box.bottom, overflow: body.scrollHeight > body.clientHeight || body.scrollWidth > body.clientWidth }
    })
    assert.ok(Math.abs(geometry.cardWidth - geometry.availableWidth) < 1, JSON.stringify(geometry))
    assert.deepEqual(geometry.frame, geometry.picture, '视频元素与可用画面区域同宽同高')
    assert.equal(geometry.fit, 'contain', '横竖方视频均完整等比居中显示')
    assert.ok(geometry.picture.height > 0 && geometry.actionsBottom <= geometry.bodyBottom, JSON.stringify(geometry))
    assert.equal(geometry.overflow, false, '矮窗口不应挤出播放区或底栏')
    if (width === 1000 && height === 900) assert.ok(geometry.picture.height > 420, '文件视频不应沿用聊天卡片高度上限')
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
    await page.screenshot({ path: join(output, `file-${shape}-${theme}-${width}-${height}.png`) })
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: '返回所在目录', exact: true }).click()
    await page.getByRole('button', { name: 'preview.webm', exact: true }).waitFor()
    assert.equal(await video.evaluate(element => element.paused), true, '返回文件列表不能继续播放后台视频')
    await video.dispose()
  }
  assert.equal(errors.length, 0, errors.join('\n'))
  console.log(`视频菜单与文件直接播放验收通过，截图：${output}`)
} finally { await browser?.close(); await server.close() }
