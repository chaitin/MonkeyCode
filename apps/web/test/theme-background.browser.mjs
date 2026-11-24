/**
 * [INPUT]: 真实工作台、外观设置、主题 Provider、本机 Chromium 与桌面 Electron。
 * [OUTPUT]: 校验静图合成与流式更新、缩放铺满、设置遮罩顶部无色带、静图旋转与恢复、主题和窄屏下的画布隔离、上传/删除和效果回退。结束时清理运行缓存，保留验收截图。
 * [POS]: node apps/web/test/theme-background.browser.mjs；只访问本机测试页面，不连接真实账号或模型。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { createServer } from 'vite'
import sharp from 'sharp'
import { electronBinary, electronEnvironment, electronSmokeArguments } from '../../desktop/scripts/electron-environment.mjs'
import { verifyStaticWallpaper } from './helpers/workspace-layout.mjs'

const require = createRequire(import.meta.url), { chromium } = require('playwright')
const root = fileURLToPath(new URL('..', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-background-'))
const scratch = join(output, 'run')
const image = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="3200" height="1600"><defs><linearGradient id="a"><stop stop-color="#19a57a"/><stop offset="0.5" stop-color="#375bb6"/><stop offset="1" stop-color="#f3a842"/></linearGradient></defs><rect width="3200" height="1600" fill="url(#a)"/><circle cx="2400" cy="300" r="250" fill="#fff"/><path d="M0 1600L800 400L1600 1600L2400 700L3200 1600" fill="#073d37"/></svg>')).png().toBuffer()
let server, browser
const errors = [], external = []
try {
  server = await createServer({
    root, configFile: join(root, 'vite.config.ts'), cacheDir: join(scratch, 'vite-cache'),
    logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false },
  })
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '需要本机 Chromium，可用 CHROME_PATH 指定')
  browser = await chromium.launch({ executablePath, headless: true })
  console.log(`验收截图：${output}`)
  const cases = [
    ['light', 'session', 1440, 'zh'], ['dark', 'session', 1440, 'zh'],
    ['century-blue', 'session', 1440, 'zh'], ['textured-gray', 'session', 1440, 'zh'],
    ['dark', 'session', 390, 'en'], ['light', 'home', 1440, 'zh'], ['system', 'home', 960, 'en'],
    ['century-blue', 'design-session', 1440, 'zh'], ['textured-gray', 'design-session', 1440, 'zh'],
  ]
  for (const [theme, scene, width, lang] of cases.filter(value => !process.env.BACKGROUND_CASE || value.join('-').includes(process.env.BACKGROUND_CASE))) {
    if (theme === 'light' && scene === 'session') {
      const entry = join(root, 'test', 'theme-background.electron.mjs')
      const args = [`--user-data-dir=${join(scratch, 'electron')}`, `--preview-origin=${server.resolvedUrls.local[0]}`, ...electronSmokeArguments(entry)]
      const { stdout } = await promisify(execFile)(electronBinary(), args, { env: electronEnvironment(), timeout: 60_000, killSignal: 'SIGKILL' })
      console.log(stdout.trim())
    }
    const context = await browser.newContext({ viewport: { width, height: 1000 }, reducedMotion: 'reduce', colorScheme: theme === 'system' ? 'dark' : 'light', hasTouch: width === 390 })
    await context.route('**/*', route => {
      const url = route.request().url()
      if (/^https?:/.test(url) && !url.startsWith(server.resolvedUrls.local[0])) { external.push(url); return route.abort() }
      return route.continue()
    })
    const page = await context.newPage()
    page.on('pageerror', error => errors.push(error.message))
    const name = `${theme}-${scene}-${width}-${lang}`
    await page.goto(`${server.resolvedUrls.local[0]}test/session-controls-preview.html?background&scene=${scene}&sidebar&theme=${theme}&lang=${lang}`)
    await page.locator('.conversation-composer').waitFor()
    const tokens = await page.evaluate(() => ['--background', '--foreground', '--primary'].map(key => getComputedStyle(document.documentElement).getPropertyValue(key)))
    const canvas = scene === 'design-session' ? page.locator('.session-workspace-tools') : null
    const canvasBefore = canvas ? await canvas.screenshot({ path: join(output, `${name}-canvas-before.png`), animations: 'disabled' }) : null
    const open = async () => {
      await page.keyboard.press('Meta+,')
      await page.getByRole('button', { name: lang === 'en' ? 'Appearance' : '外观', exact: true }).click()
      await page.getByRole('button', { name: lang === 'en' ? 'Choose background image' : '选择背景图片', exact: true }).waitFor()
    }
    await open()
    assert.equal(await page.locator('.theme-background-thumbnail').count(), 0, '没有上传时不内置图片')
    assert.equal(await page.locator('.theme-background').count(), 0)
    await page.locator('input[type=file][accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm"]').setInputFiles({ name: 'landscape.png', mimeType: 'image/png', buffer: image })
    const intensity = page.getByRole('slider', { name: lang === 'en' ? 'Interface transparency' : '界面透明度', exact: true })
    const blur = page.getByRole('slider', { name: lang === 'en' ? 'Background blur' : '背景模糊', exact: true })
    const framing = page.getByRole('group', { name: lang === 'en' ? 'Background framing' : '背景取景', exact: true })
    const center = page.getByRole('button', { name: lang === 'en' ? 'Recenter' : '恢复居中', exact: true })
    const section = page.getByRole('region', { name: lang === 'en' ? 'Custom background' : '自定义背景', exact: true })
    const remove = page.getByRole('button', { name: lang === 'en' ? 'Delete background image' : '删除背景图片', exact: true })
    await intensity.waitFor()
    await page.waitForFunction(async () => (await window.monkeyai.getPrefs()).customBackground?.opacity === 25)
    assert.equal(await intensity.inputValue(), '25')
    assert.equal(await blur.inputValue(), '3')
    assert.equal(await section.getByRole('slider').count(), 2, '只保留浓度与模糊滑杆')
    assert.equal(await framing.count(), 0, '设置不再提供取景区域')
    assert.equal(await center.count(), 0, '不再显示恢复居中按钮')
    const assertCentered = async () => {
      await verifyStaticWallpaper(fn => page.evaluate(fn))
      assert.equal(await page.locator('.app-titlebar').evaluate(node => getComputedStyle(node).backgroundColor), 'rgba(0, 0, 0, 0)', '停靠标题栏不另铺磨砂，透出同一张壁纸')
    }
    await assertCentered()
    const assertContinuousScrim = async phase => {
      const barHeight = await page.locator('.app-titlebar').evaluate(node => node.getBoundingClientRect().height)
      const shell = page.locator('.app-shell')
      const previous = await shell.evaluate(node => { const value = node.style.visibility; node.style.visibility = 'hidden'; return value })
      try {
        const strip = await page.screenshot({ path: join(output, `${name}-${phase}-modal-top.png`), clip: { x: 0, y: 0, width, height: Math.ceil(barHeight * 2) }, animations: 'disabled' })
        const { data, info } = await sharp(strip).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
        const top = Math.floor(barHeight / 2), below = Math.floor(barHeight * 1.5)
        let difference = 0
        // 测试壁纸中间上方没有纵向图案，跨标题栏两侧应只有至多一级合成舍入。
        for (let x = Math.floor(width / 2) - 30; x < Math.floor(width / 2) + 30; x++) for (let c = 0; c < 3; c++) difference = Math.max(difference, Math.abs(data[(top * info.width + x) * 4 + c] - data[(below * info.width + x) * 4 + c]))
        assert.ok(difference <= 1, `设置遮罩跨标题栏没有深浅色带，实际色阶差为 ${difference}`)
      } finally {
        await shell.evaluate((node, value) => { node.style.visibility = value }, previous)
      }
      const layer = await page.locator('[data-slot="dialog-overlay"]').last().evaluate(node => {
        const bounds = node.getBoundingClientRect(), css = getComputedStyle(node, '::before')
        return { interactionTop: bounds.top, visualTop: bounds.top + parseFloat(css.top), visualHeight: parseFloat(css.height), pointerEvents: css.pointerEvents, appRegion: css.getPropertyValue('-webkit-app-region'), viewportHeight: innerHeight }
      })
      assert.equal(layer.interactionTop, barHeight, '遮罩交互区域仍让开标题栏')
      assert.equal(layer.visualTop, 0, '单一视觉遮罩覆盖到窗口顶边')
      assert.equal(layer.visualHeight, layer.viewportHeight)
      assert.equal(layer.pointerEvents, 'none', '视觉补齐不拦截标题栏操作')
      assert.equal(layer.appRegion, 'none', '视觉补齐不扩大原生拖动范围')
    }
    await assertContinuousScrim('settings')
    const thumbnail = page.getByRole('button', { name: lang === 'en' ? 'Enlarge background image' : '放大查看背景图片', exact: true })
    await thumbnail.click()
    const viewer = page.locator('.zoom-viewer')
    await viewer.waitFor()
    assert.equal(await page.locator('[role="dialog"]').count(), 2, '在设置上层打开完整图片查看器')
    assert.equal(await page.getByRole('dialog').count(), 1, '查看大图时只有顶层弹窗可访问')
    const viewerImage = viewer.locator('img')
    assert.equal(await viewerImage.evaluate(img => getComputedStyle(img).filter), 'none', '查看大图不应用背景模糊')
    assert.equal(await viewerImage.evaluate(img => getComputedStyle(img).opacity), '1')
    const fitted = await viewer.locator('.zoom-viewer-content').getAttribute('style')
    await viewer.locator('.zoom-viewer-viewport').press('+')
    assert.notEqual(await viewer.locator('.zoom-viewer-content').getAttribute('style'), fitted, '大图可继续放大查看')
    await page.screenshot({ path: join(output, `${name}-viewer.png`), animations: 'disabled' })
    await page.keyboard.press('Escape')
    await viewer.waitFor({ state: 'hidden' })
    assert.equal(await thumbnail.evaluate(node => document.activeElement === node), true, '关闭大图后焦点回到缩略图')
    assert.equal(await page.getByRole('dialog').count(), 1, '关闭查看器后仍留在外观设置')
    await assertContinuousScrim('viewer-closed')
    const saved = await page.evaluate(async () => (await window.monkeyai.getPrefs()).customBackground)
    assert.match(saved.image, /^data:image\/webp;base64,/)
    assert.ok(saved.image.length <= 1_400_000)
    assert.deepEqual(await page.locator('.theme-background > img').evaluate(img => [img.naturalWidth, img.naturalHeight]), [2560, 1280])
    if (theme === 'light' && scene === 'home') {
      assert.equal(await section.getByRole('button', { name: '顺时针旋转 90°' }).count(), 0, '设置页不重复放旋转按钮')
      await thumbnail.click()
      const rotate = viewer.locator('.zoom-viewer-toolbar').getByRole('button', { name: '顺时针旋转 90°', exact: true })
      const pixels = () => page.locator('.theme-background-thumbnail img').evaluate(async img => {
        await img.decode()
        const canvas = document.createElement('canvas')
        canvas.width = 1; canvas.height = 1
        const ctx = canvas.getContext('2d')
        const sample = (x, y) => {
          ctx.drawImage(img, x, y, 1, 1, 0, 0, 1, 1)
          return Array.from(ctx.getImageData(0, 0, 1, 1).data)
        }
        return [sample(80, 120), sample(img.naturalWidth - 121, 80)]
      })
      const [original] = await pixels()
      for (const angle of [90, 180, 270, 0]) {
        await rotate.click()
        await page.waitForFunction(async angle => (await window.monkeyai.getPrefs()).customBackground?.rotation === angle, angle)
        if (angle === 90) {
          await page.reload()
          await page.locator('.theme-background > img').waitFor()
          await page.keyboard.press('Meta+,')
          await page.getByRole('button', { name: '外观', exact: true }).click()
          await thumbnail.click()
        }
        await page.waitForFunction(width => {
          const thumb = document.querySelector('.theme-background-thumbnail img')
          const main = document.querySelector('.theme-background > img')
          return thumb?.naturalWidth === width && main?.naturalWidth === width && main.src === thumb.src && document.documentElement.style.getPropertyValue('--theme-background-image').includes(main.src)
        }, angle % 180 ? 1280 : 2560)
        if (angle === 90) {
          assert.deepEqual((await pixels())[1], original, '顺时针旋转后像素位置正确')
          assert.equal(await viewer.locator('img').getAttribute('src'), await page.locator('.theme-background > img').getAttribute('src'))
        }
        const after = await page.evaluate(async () => (await window.monkeyai.getPrefs()).customBackground)
        assert.deepEqual(after, { ...saved, rotation: angle }, '只修改角度，不改图像字节和其他偏好')
      }
      assert.equal(await page.locator('.theme-background > img').getAttribute('src'), saved.image, '四次旋转恢复原图')
      await page.keyboard.press('Escape')
      await viewer.waitFor({ state: 'hidden' })
    }
    if (theme === 'system') {
      assert.equal(await page.locator('html').evaluate(node => node.classList.contains('dark')), true)
      await page.emulateMedia({ colorScheme: 'light' })
      await page.waitForFunction(() => !document.documentElement.classList.contains('dark'))
      assert.equal(await page.locator('.theme-background > img').getAttribute('src'), saved.image)
      await page.emulateMedia({ colorScheme: 'dark' })
      await page.waitForFunction(() => document.documentElement.classList.contains('dark'))
    }
    if (theme === 'light' && scene === 'session') {
      await page.getByRole('button', { name: '深色', exact: true }).click()
      assert.equal(await page.locator('html').evaluate(node => node.classList.contains('dark')), true)
      assert.equal(await page.locator('.theme-background > img').getAttribute('src'), saved.image)
      await page.getByRole('button', { name: '浅色', exact: true }).click()
      const fittedImage = await sharp({ create: { width: 1440, height: 1000, channels: 3, background: '#607d82' } }).png().toBuffer()
      await page.locator('input[type=file][accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm"]').setInputFiles({ name: 'fitted.png', mimeType: 'image/png', buffer: fittedImage })
      await page.waitForFunction(() => document.querySelector('.theme-background > img')?.naturalWidth === 1440)
      await page.setViewportSize({ width: 1600, height: 1000 })
      await assertCentered()
      await page.setViewportSize({ width, height: 1000 })
      await assertCentered()
      const replacement = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#274d72' } }).jpeg().toBuffer()
      await page.locator('input[type=file][accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm"]').setInputFiles({ name: 'replacement.jpg', mimeType: 'image/jpeg', buffer: replacement })
      await page.waitForFunction(async old => (await window.monkeyai.getPrefs()).customBackground?.image !== old, saved.image)
      assert.equal((await page.evaluate(() => window.monkeyai.getPrefs())).customBackground.opacity, 25)
    }
    // 拖动中只预览，松手后才落盘。
    await intensity.scrollIntoViewIfNeeded()
    const box = await intensity.boundingBox()
    const point = value => ({ x: box.x + 8 + (box.width - 16) * value / 100, y: box.y + box.height / 2 })
    const start = point(25), end = point(30)
    try {
      await page.mouse.move(start.x, start.y)
      await page.mouse.down()
      await page.mouse.move(end.x, end.y, { steps: 10 })
      assert.equal(await intensity.inputValue(), '30')
    } catch (error) {
      await page.screenshot({ path: join(output, `${name}-slider-failure.png`), animations: 'disabled' })
      console.error('背景滑杆失败现场', { name, box, start, end, state: await page.evaluate(() => ({ dialogs: document.querySelectorAll('[role="dialog"]').length, sliders: document.querySelectorAll('input[type="range"]').length, url: location.href })) })
      throw error
    }
    assert.equal(await page.locator('.theme-background > img').evaluate(img => img.style.opacity), '0.3')
    assert.equal((await page.evaluate(() => window.monkeyai.getPrefs())).customBackground.opacity, 25)
    await page.mouse.up()
    await page.waitForFunction(async () => (await window.monkeyai.getPrefs()).customBackground?.opacity === 30)
    await blur.focus()
    await page.keyboard.press('Home')
    await page.waitForFunction(async () => (await window.monkeyai.getPrefs()).customBackground?.blur === 0)
    await page.evaluate(async () => {
      const { usePrefs } = await import('/src/shared/prefs/store.ts')
      const state = usePrefs.getState()
      await state.saveBackground({ ...state.customBackground, x: 5, y: 90 })
    })
    await assertCentered()
    assert.equal(await intensity.inputValue(), '30', '历史位置不影响浓度')
    assert.equal(await blur.inputValue(), '0', '历史位置不影响模糊')
    assert.equal(await page.getByRole('dialog').evaluate(node => node.scrollWidth > node.clientWidth), false)
    await page.screenshot({ path: join(output, `${name}-settings.png`), animations: 'disabled' })
    await page.keyboard.press('Escape')
    await page.getByRole('dialog').waitFor({ state: 'hidden' })
    await page.mouse.move(width - 2, 2)
    assert.deepEqual(await page.evaluate(() => ['--background', '--foreground', '--primary'].map(key => getComputedStyle(document.documentElement).getPropertyValue(key))), tokens, '背景不修改主题配色')
    if (canvas) {
      const wash = await page.locator('.design-canvas-viewport').evaluate(node => {
        const probe = document.createElement('span')
        probe.style.backgroundColor = 'var(--theme-surface-veil)'
        node.append(probe)
        const expected = getComputedStyle(probe).backgroundColor
        probe.remove()
        return {
          viewport: getComputedStyle(node).backgroundColor,
          pane: getComputedStyle(node.closest('.workbench-pane')).backgroundColor,
          expected,
        }
      })
      assert.equal(wash.pane, wash.expected, '画布面板底色跟随界面透明度')
      assert.equal(wash.viewport, 'rgba(0, 0, 0, 0)', '默认画布透出面板底色')
      await canvas.screenshot({ path: join(output, `${name}-canvas-after.png`), animations: 'disabled' })
    }
    assert.equal(await page.locator('.app-viewport').evaluate(node => getComputedStyle(node).backgroundColor), 'rgba(0, 0, 0, 0)')
    await page.screenshot({ path: join(output, `${name}-workspace.png`), animations: 'disabled' })
    await page.reload()
    await page.locator('.theme-background > img').waitFor()
    assert.equal(await page.locator('.theme-background > img').evaluate(img => img.style.opacity), '0.3', '重开恢复背景和参数')
    await assertCentered()
    // 更换文件失败和磁盘写入失败均保留已有背景，并允许重试。
    await page.keyboard.press('Meta+,')
    await page.getByRole('button', { name: lang === 'en' ? 'Appearance' : '外观', exact: true }).click()
    await intensity.waitFor()
    const file = page.locator('input[type=file][accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm"]')
    for (const invalid of [
      { name: 'unsupported.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>') },
      { name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('not a real image') },
      { name: 'large.png', mimeType: 'image/png', buffer: Buffer.alloc(21 * 1024 * 1024) },
    ]) {
      const original = await page.locator('.theme-background > img').getAttribute('src')
      await file.setInputFiles(invalid)
      await page.getByRole('button', { name: lang === 'en' ? 'Change image' : '更换图片', exact: true }).waitFor()
      assert.equal(await page.locator('.theme-background > img').getAttribute('src'), original)
    }
    await page.evaluate(() => {
      const save = window.monkeyai.setPrefs
      window.monkeyai.setPrefs = async patch => {
        if ('customBackground' in patch) throw new Error('disk_full')
        return save(patch)
      }
      window.restoreBackgroundWriter = () => { window.monkeyai.setPrefs = save }
    })
    await intensity.press('ArrowRight')
    await page.getByText(lang === 'en' ? 'The background could not be saved. Your previous background has been restored. Try again.' : '背景保存失败，已恢复原来的背景，请重试。', { exact: true }).waitFor()
    assert.equal(await intensity.inputValue(), '30')
    assert.equal(await page.locator('.theme-background > img').evaluate(img => img.style.opacity), '0.3', '保存失败恢复原浓度')
    await assertCentered()
    await remove.click()
    await page.getByRole('button', { name: lang === 'en' ? 'Change image' : '更换图片', exact: true }).waitFor()
    assert.equal(await page.locator('.theme-background-thumbnail').count(), 1, '移除失败仍保留缩略图')
    await page.evaluate(() => window.restoreBackgroundWriter())
    await remove.click()
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-custom-background'))
    await page.getByRole('button', { name: lang === 'en' ? 'Choose background image' : '选择背景图片', exact: true }).waitFor()
    assert.equal(await page.locator('.theme-background-thumbnail').count(), 0, '删除后不再显示缩略图')
    assert.equal(await framing.count(), 0, '删除后不再显示取景控件')
    assert.equal(await remove.count(), 0, '无背景图片时不显示删除按钮')
    assert.deepEqual(await page.evaluate(() => ['image', 'opacity', 'blur', 'position'].map(name => document.documentElement.style.getPropertyValue(`--theme-background-${name}`))), ['', '', '', ''], '删除后清理标题栏和侧栏的壁纸参数')
    assert.equal((await page.evaluate(() => window.monkeyai.getPrefs())).customBackground, null)
    await page.reload()
    await page.locator('.conversation-composer').waitFor()
    assert.equal(await page.locator('.theme-background').count(), 0)
    assert.equal((await page.evaluate(() => window.monkeyai.getPrefs())).customBackground, null, '重开后仍然保持已删除，不恢复示例图')
    console.log(`通过 ${name}`)
    await context.close()
  }
  assert.deepEqual(errors, [], '真实组件没有运行错误')
  assert.deepEqual(external, [], '图片处理和保存不访问外部服务')
  console.log(`背景功能回归通过，截图：${output}`)
} finally {
  const closed = await Promise.allSettled([browser?.close(), server?.close()])
  await rm(scratch, { recursive: true, force: true, maxRetries: 3 })
  for (const result of closed) if (result.status === 'rejected') throw result.reason
}
