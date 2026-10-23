/**
 * [INPUT]: 真实设计工作台、四种主题及隔离的本地壁纸偏好。
 * [OUTPUT]: 验证抽屉同色/画布隔离，以及仅创建页的收起窄栏轻微提白、展开及其他页面不变。
 * [POS]: node apps/web/test/sidebar-background.browser.mjs；截图与像素比较只在本机隔离页面运行。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import sharp from 'sharp'

const require = createRequire(import.meta.url), { chromium } = require('playwright')
const root = fileURLToPath(new URL('..', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-sidebar-background-'))
const server = await createServer({ root, configFile: join(root, 'vite.config.ts'), logLevel: 'error', server: { host: '127.0.0.1', port: 0 } })
const wallpaper = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="2400" height="1600"><defs><linearGradient id="g" x2="100%" y2="100%"><stop stop-color="#165c43"/><stop offset="1" stop-color="#6aa6cb"/></linearGradient></defs><rect width="2400" height="1600" fill="url(#g)"/><circle cx="160" cy="40" r="120" fill="#e6ad61"/><path d="M0 800L800 300L1600 1000L2400 700V1600H0Z" fill="#34564a"/></svg>')).png().toBuffer()
const background = { image: 'data:image/png;base64,' + wallpaper.toString('base64'), opacity: 30, blur: 4, x: 70, y: 40 }
const errors = []
const plainTitlebars = new Map()
const raw = image => sharp(image).ensureAlpha().raw().toBuffer()
let browser
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '需要本机 Chromium，可用 CHROME_PATH 指定')
  browser = await chromium.launch({ executablePath, headless: true })
  console.log(`侧栏验收截图：${output}`)
  for (const theme of ['light', 'dark', 'century-blue', 'textured-gray']) {
    for (const withWallpaper of [false, true]) {
      const name = `${theme}-${withWallpaper ? 'wallpaper' : 'plain'}`
      const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' })
      await context.addInitScript(value => localStorage.setItem('monkeyai.prefs', JSON.stringify({ customBackground: value })), withWallpaper ? background : null)
      const page = await context.newPage()
      page.on('pageerror', error => errors.push(error.message))
      await page.goto(`${server.resolvedUrls.local[0]}test/session-controls-preview.html?background&scene=design-session&theme=${theme}`)
      const canvas = page.locator('.design-session-canvas')
      const sidebar = page.locator('.app-sidebar[data-slot="sidebar-container"]')
      const inner = sidebar.locator('[data-slot="sidebar-inner"]')
      const gap = page.locator('[data-slot="sidebar-gap"]')
      const state = page.locator('[data-slot="sidebar"][data-state]')
      await canvas.waitFor()
      assert.equal(await inner.evaluate(node => getComputedStyle(node, '::after').content), 'none', '设计会话不添加创建页的提白层')
      await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-gap"]').getBoundingClientRect().width === 48)
      await page.waitForFunction(value => document.documentElement.hasAttribute('data-custom-background') === value, withWallpaper)
      if (withWallpaper) await page.locator('.theme-background > img').evaluate(async img => {
        await img.decode()
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      })
      const original = await canvas.boundingBox()
      const titlebar = page.locator('.app-titlebar')
      const chrome = () => titlebar.evaluate(node => {
        const css = getComputedStyle(node)
        return { background: css.background, height: css.height, position: css.position, appRegion: css.getPropertyValue('-webkit-app-region'), zIndex: css.zIndex }
      })
      const checkSidebarCap = async phase => {
        if (!withWallpaper) return
        const bounds = await inner.boundingBox(), bar = await titlebar.boundingBox()
        const clip = { x: bounds.x, y: bar.y, width: Math.floor(bounds.width), height: Math.floor(bar.height) }
        assert.equal(bounds.y, bar.y, '抽屉本身从窗口顶边开始')
        const actual = await page.screenshot({ path: join(output, `${name}-${phase}-cap.png`), clip, animations: 'disabled' })
        await titlebar.evaluate(node => { node.style.visibility = 'hidden' })
        const reference = await page.screenshot({ path: join(output, `${name}-${phase}-cap-reference.png`), clip, animations: 'disabled' })
        await titlebar.evaluate(node => node.style.removeProperty('visibility'))
        assert.equal((await raw(actual)).equals(await raw(reference)), true, `${phase}：顶部预留区完整显示抽屉自己的背景，不被标题栏盖出缺口`)
        const hitsTitlebar = await page.evaluate(({ x, y, width, height }) => [8, width / 2, width - 3].every(offset => document.elementFromPoint(x + offset, y + height / 2)?.closest('.app-titlebar')), clip)
        assert.equal(hitsTitlebar, true, `${phase}：补齐的背景不拦截标题栏拖动区域`)
        const contents = inner.locator(':scope > *')
        const previousContent = await contents.evaluateAll(nodes => nodes.map(node => { const value = node.style.opacity; node.style.opacity = '0'; return value }))
        try {
          const surfaceClip = { ...bounds, width: Math.floor(bounds.width), height: Math.floor(bounds.height) }
          const surface = await page.screenshot({ path: join(output, `${name}-${phase}-surface.png`), clip: surfaceClip, animations: 'disabled' })
          const shells = page.locator('.app-titlebar,.app-shell')
          const previousShell = await shells.evaluateAll(nodes => nodes.map(node => { const value = node.style.opacity; node.style.opacity = '0'; return value }))
          let wallpaperSurface
          try {
            wallpaperSurface = await page.screenshot({ path: join(output, `${name}-${phase}-surface-reference.png`), clip: surfaceClip, animations: 'disabled' })
          } finally {
            await shells.evaluateAll((nodes, values) => nodes.forEach((node, i) => { node.style.opacity = values[i] }), previousShell)
          }
          const actualPixels = await raw(surface), expectedPixels = await raw(wallpaperSurface)
          assert.equal(actualPixels.length, expectedPixels.length)
          let difference = 0, total = 0
          for (let i = 0; i < actualPixels.length; i++) {
            const delta = Math.abs(actualPixels[i] - expectedPixels[i])
            difference = Math.max(difference, delta)
            total += delta
          }
          // img 与独立背景层经滤镜/缩放后，个别通道可能出现两级舍入；整块平均差仍必须小于一级。
          const average = total / (actualPixels.length / 4 * 3)
          assert.ok(difference <= 2 && average < 1, `${phase}：抽屉与同位置背景不能有独立深浅，最大/平均色阶差为 ${difference}/${average}`)
        } finally {
          await contents.evaluateAll((nodes, values) => nodes.forEach((node, i) => { node.style.opacity = values[i] }), previousContent)
        }
      }
      const initialChrome = await chrome()
      if (!withWallpaper) plainTitlebars.set(theme, initialChrome)
      else {
        const wallpaperRegion = await titlebar.evaluate(node => getComputedStyle(node, '::before').getPropertyValue('-webkit-app-region'))
        assert.equal(wallpaperRegion, 'none', '整窗壁纸伪层不能继承标题栏拖动区域，也不能用 no-drag 扣掉正常标题栏')
        assert.equal(initialChrome.appRegion, 'drag', '标题栏本身仍可拖动窗口')
        const barBounds = await titlebar.boundingBox()
        const actualBar = await titlebar.screenshot({ path: join(output, `${name}-titlebar.png`), animations: 'disabled' })
        await page.locator('.app-titlebar,.app-shell').evaluateAll(nodes => nodes.forEach(node => { node.style.visibility = 'hidden' }))
        const expectedBar = await page.screenshot({ path: join(output, `${name}-titlebar-reference.png`), clip: barBounds, animations: 'disabled' })
        await page.locator('.app-titlebar,.app-shell').evaluateAll(nodes => nodes.forEach(node => node.style.removeProperty('visibility')))
        const left = Math.ceil((await sidebar.boundingBox()).width)
        const crop = { left, top: 0, width: Math.floor(barBounds.width) - left, height: Math.floor(barBounds.height) }
        const actualPixels = await raw(await sharp(actualBar).extract(crop).toBuffer()), expectedPixels = await raw(await sharp(expectedBar).extract(crop).toBuffer())
        const maxDifference = actualPixels.reduce((max, value, index) => Math.max(max, Math.abs(value - expectedPixels[index])), 0)
        // img 与背景伪层独立合成时，每通道可能有 1/255 的取整差；不允许额外底色、噪点或取景偏移。
        assert.ok(maxDifference <= 1, `标题栏与同位置壁纸的每通道差不超过 1，实际为 ${maxDifference}`)
        for (const key of ['height', 'position', 'appRegion', 'zIndex']) assert.equal(initialChrome[key], plainTitlebars.get(theme)[key], '壁纸不改变标题栏高度、层级和窗口拖动区域')
        await checkSidebarCap('collapsed')
        const isolatedBar = await titlebar.screenshot({ animations: 'disabled' })
        await page.evaluate(() => {
          const probe = document.createElement('div')
          probe.dataset.titlebarProbe = ''
          probe.style.cssText = 'position:fixed;inset:0 0 auto;height:var(--titlebar-height);z-index:29;pointer-events:none;background:rgb(240,20,50)'
          document.getElementById('root').append(probe)
        })
        const redBar = await titlebar.screenshot({ animations: 'disabled' })
        await page.locator('[data-titlebar-probe]').evaluate(node => { node.style.background = 'rgb(10,50,240)' })
        const blueBar = await titlebar.screenshot({ animations: 'disabled' })
        await page.locator('[data-titlebar-probe]').evaluate(node => node.remove())
        const redPixels = await raw(redBar), actualBarPixels = await raw(isolatedBar)
        if (!redPixels.equals(actualBarPixels)) {
          await sharp(redBar).toFile(join(output, `${name}-titlebar-red.png`))
          await sharp(blueBar).toFile(join(output, `${name}-titlebar-blue.png`))
          console.error('标题栏隔离差异', { name, max: redPixels.reduce((max, value, index) => Math.max(max, Math.abs(value - actualBarPixels[index])), 0), overlays: await page.locator('[data-slot="dialog-overlay"]').count() })
        }
        assert.equal(redPixels.equals(actualBarPixels), true, '标题栏不能透出后方界面')
        assert.equal((await raw(blueBar)).equals(actualBarPixels), true, '后方颜色变化不影响标题栏')
      }
      // 在真实画布内放高饱和探针，避免只测空画布却漏掉海报串色。
      await canvas.evaluate(node => {
        const probe = document.createElement('div')
        probe.dataset.sidebarColorProbe = ''
        probe.style.cssText = 'position:absolute;inset:0;z-index:1;pointer-events:none;background:rgb(240,20,50)'
        node.append(probe)
      })
      await sidebar.hover({ position: { x: 20, y: 450 } })
      await page.waitForFunction(() => document.querySelector('.app-sidebar[data-slot="sidebar-container"]')?.getBoundingClientRect().width >= 255)
      assert.equal(await state.getAttribute('data-state'), 'collapsed')
      assert.equal(await state.getAttribute('data-collapsible'), '')
      assert.equal((await gap.boundingBox()).width, 48, '悬停仍只占窄栏宽度')
      assert.deepEqual(await canvas.boundingBox(), original, '悬停不移动或缩放画布')
      await checkSidebarCap('hover')
      const edge = await sidebar.evaluate(node => {
        const css = getComputedStyle(node)
        return { width: css.borderRightWidth, shadow: css.boxShadow }
      })
      assert.equal(edge.width, '1px')
      assert.notEqual(edge.shadow, 'none')
      const red = await inner.screenshot({ path: join(output, `${name}-red-underlay.png`), animations: 'disabled' })
      const beforeProbe = await page.locator('[data-sidebar-color-probe]').evaluate(node => getComputedStyle(node).backgroundColor)
      await page.locator('[data-sidebar-color-probe]').evaluate(node => { node.style.backgroundColor = 'rgb(10,50,240)' })
      const blue = await inner.screenshot({ path: join(output, `${name}-blue-underlay.png`), animations: 'disabled' })
      assert.notEqual(await page.locator('[data-sidebar-color-probe]').evaluate(node => getComputedStyle(node).backgroundColor), beforeProbe)
      assert.equal((await raw(red)).equals(await raw(blue)), true, '画布变红或变蓝，侧栏的每一个像素均不变')
      // 壁纸不能越过侧栏边界，未覆盖画布区域的颜色探针必须原样可见。
      const sample = await sharp(await page.screenshot({ animations: 'disabled' })).extract({ left: 350, top: 500, width: 1, height: 1 }).raw().toBuffer()
      assert.deepEqual([...sample], [10, 50, 240])
      if (withWallpaper) {
        const layer = await inner.evaluate(node => {
          const css = getComputedStyle(node, '::before')
          return { opacity: css.opacity, image: css.backgroundImage, position: css.backgroundPosition, filter: css.filter }
        })
        assert.equal(Number(layer.opacity), background.opacity / 100, '悬停展开与窗口壁纸保持相同浓度')
        assert.ok(layer.image.includes(background.image), '侧栏重画同一张壁纸，而不是透出下面的内容')
        assert.equal(layer.position, '50% 50%', '历史取景参数不再影响侧栏居中显示')
        assert.ok(layer.filter.includes('blur(4px)'))
        await inner.evaluate(node => node.style.setProperty('--theme-background-opacity', '0'))
        const noWallpaper = await inner.screenshot({ animations: 'disabled' })
        assert.equal((await raw(blue)).equals(await raw(noWallpaper)), false, '隔离画布的同时仍然显示同浓度壁纸')
        await inner.evaluate(node => node.style.removeProperty('--theme-background-opacity'))
      }
      await page.screenshot({ path: join(output, `${name}-hover.png`), animations: 'disabled' })
      await sidebar.locator('.sidebar-user-button').click()
      const menu = page.getByRole('menu')
      await menu.waitFor()
      assert.equal(await menu.evaluate(node => Boolean(node.closest('[data-slot="sidebar-inner"]'))), false, '账号菜单在独立层弹出，不被侧栏壁纸裁切')
      assert.ok((await menu.boundingBox()).width > 100)
      await page.keyboard.press('Escape')
      await menu.waitFor({ state: 'hidden' })
      await sidebar.locator('[data-slot="sidebar-trigger"]').click()
      await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-gap"]').getBoundingClientRect().width >= 255)
      await page.mouse.move(1000, 10)
      const pinned = await canvas.boundingBox()
      assert.ok(pinned.x > original.x, '固定展开为侧栏预留完整宽度')
      assert.ok(pinned.width < original.width, '画布区域随固定侧栏调整，不再被覆盖')
      assert.equal(await state.getAttribute('data-state'), 'expanded')
      if (withWallpaper) assert.equal(Number(await inner.evaluate(node => getComputedStyle(node, '::before').opacity)), background.opacity / 100)
      await checkSidebarCap('pinned')
      const resizeFrom = await sidebar.boundingBox()
      await page.mouse.move(resizeFrom.x + resizeFrom.width - 3, 350)
      await page.mouse.down()
      await page.mouse.move(resizeFrom.x + resizeFrom.width + 61, 350, { steps: 8 })
      await page.mouse.up()
      await page.waitForFunction(width => document.querySelector('[data-slot="sidebar-gap"]').getBoundingClientRect().width >= width, resizeFrom.width + 63)
      await page.mouse.move(1000, 10)
      await checkSidebarCap('resized')
      await sidebar.locator('[data-slot="sidebar-trigger"]').click()
      await page.mouse.move(1000, 10)
      await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-gap"]').getBoundingClientRect().width === 48)
      assert.deepEqual(await canvas.boundingBox(), original, '收起后恢复原来的画布尺寸')
      await checkSidebarCap('collapsed-again')
      if (withWallpaper) {
        await page.evaluate(async () => {
          const { usePrefs } = await import('/src/shared/prefs/store.ts')
          const state = usePrefs.getState()
          state.previewBackground({ ...state.customBackground, x: 20, y: 75, blur: 6 })
        })
        await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--theme-background-blur') === '6px')
        assert.equal(await inner.evaluate(node => getComputedStyle(node, '::before').backgroundPosition), '50% 50%', '效果预览仍然保持居中')
        assert.equal(await page.locator('.theme-background > img').evaluate(img => getComputedStyle(img).objectPosition), '50% 50%')
        await page.evaluate(async () => {
          const { usePrefs } = await import('/src/shared/prefs/store.ts')
          await usePrefs.getState().saveBackground(null)
        })
        await page.waitForFunction(() => !document.documentElement.hasAttribute('data-custom-background'))
        assert.deepEqual(await page.evaluate(() => ['image', 'opacity', 'blur', 'position'].map(name => document.documentElement.style.getPropertyValue(`--theme-background-${name}`))), ['', '', '', ''], '移除背景清理所有壁纸参数')
        assert.deepEqual(await chrome(), plainTitlebars.get(theme), '移除壁纸后恢复原主题标题栏')
      }
      console.log(`通过 ${name}`)
      await context.close()
    }
  }
  for (const theme of ['century-blue', 'textured-gray']) for (const scene of ['home', 'session']) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' })
    await context.addInitScript(value => localStorage.setItem('monkeyai.prefs', JSON.stringify({ customBackground: value })), background)
    const page = await context.newPage()
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(`${server.resolvedUrls.local[0]}test/session-controls-preview.html?background&scene=${scene}&theme=${theme}`)
    await page.locator('.conversation-composer').waitFor()
    await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-gap"]').getBoundingClientRect().width === 48)
    await page.locator('.theme-background > img').evaluate(img => img.decode())
    const inner = page.locator('.app-sidebar [data-slot="sidebar-inner"]')
    const tint = () => inner.evaluate(node => {
      const css = getComputedStyle(node, '::after')
      return { content: css.content, background: css.backgroundColor, pointerEvents: css.pointerEvents, zIndex: css.zIndex }
    })
    const name = `${theme}-${scene}`
    if (scene === 'home') {
      assert.deepEqual(await tint(), { content: '\"\"', background: 'rgba(255, 255, 255, 0.04)', pointerEvents: 'none', zIndex: '-1' }, '创建页收起窄栏只叠加 4% 白色，不遮挡图标或点击')
      assert.equal(await page.evaluate(() => Boolean(document.elementFromPoint(20, 16)?.closest('.app-titlebar'))), true, '提白层不拦截顶部拖动区域')
      const after = await page.screenshot({ path: join(output, `${name}-collapsed-tint.png`), animations: 'disabled' })
      const hideTint = await page.addStyleTag({ content: '.app-sidebar [data-slot="sidebar-inner"]::after { display: none !important; }' })
      const before = await page.screenshot({ path: join(output, `${name}-collapsed-before.png`), animations: 'disabled' })
      await hideTint.evaluate(node => node.remove())
      const strip = { left: 0, top: 0, width: 48, height: 1000 }
      const afterStrip = await raw(await sharp(after).extract(strip).toBuffer()), beforeStrip = await raw(await sharp(before).extract(strip).toBuffer())
      assert.ok(afterStrip.some((value, i) => value > beforeStrip[i]), '窄栏实际像素确实略微提亮')
      const outside = { left: 48, top: 0, width: 1392, height: 1000 }
      assert.equal((await raw(await sharp(after).extract(outside).toBuffer())).equals(await raw(await sharp(before).extract(outside).toBuffer())), true, '窄栏之外画面逐像素保持不变')
    } else assert.equal((await tint()).content, 'none', '普通会话收起窄栏保持原状')
    await page.locator('.app-sidebar[data-slot="sidebar-container"]').hover({ position: { x: 20, y: 450 } })
    await page.waitForFunction(() => document.querySelector('.app-sidebar[data-slot="sidebar-container"]')?.getBoundingClientRect().width >= 255)
    assert.equal((await tint()).content, 'none', '悬停展开不提白')
    await page.locator('.app-sidebar [data-slot="sidebar-trigger"]').click()
    await page.mouse.move(1000, 10)
    assert.equal((await tint()).content, 'none', '固定展开不提白')
    await page.locator('.app-sidebar [data-slot="sidebar-trigger"]').click()
    await page.mouse.move(1000, 10)
    await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-gap"]').getBoundingClientRect().width === 48)
    assert.equal((await tint()).content, scene === 'home' ? '\"\"' : 'none', '重新收起只在创建页恢复提白')
    await page.evaluate(async () => { const { usePrefs } = await import('/src/shared/prefs/store.ts'); await usePrefs.getState().saveBackground(null) })
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-custom-background'))
    assert.equal((await tint()).content, 'none', '无背景图时保持原主题')
    console.log(`通过创建页提白范围 ${name}`)
    await context.close()
  }
  assert.deepEqual(errors, [])
  console.log(`侧栏背景与布局回归通过：${output}`)
} finally {
  await browser?.close()
  await server.close()
}
