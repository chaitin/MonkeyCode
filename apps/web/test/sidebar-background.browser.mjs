/**
 * [INPUT]: 真实设计工作台、四种主题及隔离的本地壁纸偏好。
 * [OUTPUT]: 验证窄栏壁纸对齐、收起不误展开，以及点击展开后两个面板对齐且不互相遮挡。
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
      const canvas = page.locator('.session-workspace-tools')
      const sidebar = page.locator('.app-sidebar[data-slot="sidebar-container"]')
      const inner = sidebar.locator('[data-slot="sidebar-inner"]')
      const gap = page.locator('[data-slot="sidebar-gap"]')
      const state = page.locator('[data-slot="sidebar"][data-state]')
      await canvas.waitFor()
      await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-gap"]').getBoundingClientRect().width === 60)
      await page.waitForFunction(value => document.documentElement.hasAttribute('data-custom-background') === value, withWallpaper)
      assert.equal(await inner.evaluate(node => getComputedStyle(node, '::after').content), withWallpaper ? '\"\"' : 'none', '有壁纸时设计会话同样保留侧栏分区，无壁纸时保持原主题')
      if (withWallpaper) await page.locator('.theme-background > img').evaluate(async img => {
        await img.decode()
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      })
      const original = await canvas.boundingBox()
      const titlebar = page.locator('.app-titlebar')
      const chrome = () => titlebar.evaluate(node => {
        const css = getComputedStyle(node)
        return { background: css.background, backgroundColor: css.backgroundColor, height: css.height, position: css.position, appRegion: css.getPropertyValue('-webkit-app-region'), zIndex: css.zIndex }
      })
      const checkSidebarCap = async phase => {
        if (!withWallpaper) return
        const bounds = await inner.boundingBox(), bar = await titlebar.boundingBox()
        const clip = { x: bounds.x, y: bar.y, width: Math.floor(bounds.width), height: Math.floor(bar.height) }
        if (phase === 'pinned' || phase === 'resized') {
          const main = await page.locator('.app-viewport').boundingBox()
          assert.equal(bounds.y, main.y)
          assert.equal(bounds.height, main.height)
          assert.equal(main.x - bounds.x - bounds.width, 8, '两块面板间有独立间隙')
          assert.ok(bounds.y >= bar.y + bar.height, '展开面板不侵入标题栏')
          return
        }
        assert.equal(bounds.y, bar.y, '窄栏从窗口顶边开始')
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
          const tintedSurface = await page.screenshot({ path: join(output, `${name}-${phase}-surface.png`), clip: surfaceClip, animations: 'disabled' })
          const hideTint = await page.addStyleTag({ content: '.app-sidebar [data-slot="sidebar-inner"]::after { display: none !important; }' })
          let surface
          try {
            surface = await page.screenshot({ clip: surfaceClip, animations: 'disabled' })
          } finally {
            await hideTint.evaluate(node => node.remove())
          }
          assert.equal((await raw(tintedSurface)).equals(await raw(surface)), false, `${phase}：侧栏轻底色实际可见`)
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
          assert.ok(difference <= 2 && average < 1, `${phase}：移除分区层后侧栏仍与同位置壁纸对齐，最大/平均色阶差为 ${difference}/${average}`)
        } finally {
          await contents.evaluateAll((nodes, values) => nodes.forEach((node, i) => { node.style.opacity = values[i] }), previousContent)
        }
      }
      const initialChrome = await chrome()
      if (!withWallpaper) plainTitlebars.set(theme, initialChrome)
      else {
        assert.equal(initialChrome.appRegion, 'drag', '标题栏本身仍可拖动窗口')
        assert.equal(initialChrome.backgroundColor, 'rgba(0, 0, 0, 0)', '停靠标题栏不另铺静态磨砂')
        const barBounds = await titlebar.boundingBox()
        const left = Math.ceil((await sidebar.boundingBox()).width)
        const barClip = { x: barBounds.x + left, y: barBounds.y, width: Math.floor(barBounds.width) - left, height: Math.floor(barBounds.height) }
        const actualBar = await page.screenshot({ path: join(output, `${name}-titlebar.png`), clip: barClip, animations: 'disabled' })
        await page.locator('.app-titlebar,.app-shell').evaluateAll(nodes => nodes.forEach(node => { node.style.visibility = 'hidden' }))
        const expectedBar = await page.screenshot({ path: join(output, `${name}-titlebar-reference.png`), clip: barClip, animations: 'disabled' })
        await page.locator('.app-titlebar,.app-shell').evaluateAll(nodes => nodes.forEach(node => node.style.removeProperty('visibility')))
        const actualPixels = await raw(actualBar), expectedPixels = await raw(expectedBar)
        const maxDifference = actualPixels.reduce((max, value, index) => Math.max(max, Math.abs(value - expectedPixels[index])), 0)
        assert.ok(maxDifference <= 1, `标题栏与缝隙透出的是同一张壁纸，每通道差不超过 1，实际为 ${maxDifference}`)
        for (const key of ['height', 'position', 'appRegion', 'zIndex']) assert.equal(initialChrome[key], plainTitlebars.get(theme)[key], '壁纸不改变标题栏高度、层级和窗口拖动区域')
        await checkSidebarCap('collapsed')
      }
      await sidebar.locator('.sidebar-brand').hover({ position: { x: 3, y: 4 } })
      assert.equal(await state.getAttribute('data-collapsible'), 'icon', '悬停不打开覆盖层')
      assert.deepEqual(await canvas.boundingBox(), original)
      await sidebar.locator('.sidebar-compact-expand').click()
      await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-gap"]').getBoundingClientRect().width >= 255)
      const panels = await page.locator('.app-sidebar [data-slot="sidebar-inner"], .app-viewport').evaluateAll(nodes => nodes.map(n => ({ radius: getComputedStyle(n).borderRadius, rect: n.getBoundingClientRect().toJSON() })))
      assert.equal(panels.length, 2)
      for (const panel of panels) assert.equal(panel.radius, '22px')
      assert.equal(panels[1].rect.left - panels[0].rect.right, 8)
      assert.equal(panels[0].rect.top, panels[1].rect.top)
      assert.equal(panels[0].rect.bottom, panels[1].rect.bottom)
      await sidebar.locator('.sidebar-user-button').click()
      const menu = page.getByRole('menu')
      await menu.waitFor()
      assert.equal(await menu.evaluate(node => Boolean(node.closest('[data-slot="sidebar-inner"]'))), false, '账号菜单在独立层弹出，不被侧栏壁纸裁切')
      assert.ok((await menu.boundingBox()).width > 100)
      await page.keyboard.press('Escape')
      await menu.waitFor({ state: 'hidden' })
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
      await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-gap"]').getBoundingClientRect().width === 60)
      assert.deepEqual(await canvas.boundingBox(), original, '收起后恢复原来的画布尺寸')
      await page.waitForFunction(() => document.querySelector('.app-sidebar').getBoundingClientRect().width === 60)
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
  for (const theme of ['light', 'dark', 'century-blue', 'textured-gray']) for (const scene of ['home', 'session']) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' })
    await context.addInitScript(value => localStorage.setItem('monkeyai.prefs', JSON.stringify({ customBackground: value })), background)
    const page = await context.newPage()
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(`${server.resolvedUrls.local[0]}test/session-controls-preview.html?background&scene=${scene}&theme=${theme}`)
    await page.locator('.conversation-composer').waitFor()
    await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-gap"]').getBoundingClientRect().width === 60)
    await page.locator('.theme-background > img').evaluate(img => img.decode())
    const inner = page.locator('.app-sidebar [data-slot="sidebar-inner"]')
    const tint = () => inner.evaluate(node => {
      const css = getComputedStyle(node, '::after')
      return { content: css.content, background: css.backgroundColor, image: css.backgroundImage, shadow: css.boxShadow, pointerEvents: css.pointerEvents, zIndex: css.zIndex }
    })
    const name = `${theme}-${scene}`
    const collapsedTint = await tint()
    assert.equal(collapsedTint.content, '\"\"', '创建页和会话页都显示侧栏分区')
    assert.equal(collapsedTint.pointerEvents, 'none', '分区层不拦截点击')
    assert.equal(collapsedTint.zIndex, '-1', '分区层位于图标下方')
    assert.equal(collapsedTint.shadow, 'none', '侧栏不画通高硬边或阴影')
    assert.ok(collapsedTint.image.includes('linear-gradient'), '侧栏分区在右缘逐渐淡出')
    assert.equal(await page.evaluate(() => Boolean(document.elementFromPoint(20, 16)?.closest('.app-titlebar'))), true, '分区层不拦截顶部拖动区域')
    const after = await page.screenshot({ path: join(output, `${name}-collapsed-tint.png`), animations: 'disabled' })
    const hideTint = await page.addStyleTag({ content: '.app-sidebar [data-slot="sidebar-inner"]::after { display: none !important; }' })
    const before = await page.screenshot({ path: join(output, `${name}-collapsed-before.png`), animations: 'disabled' })
    await hideTint.evaluate(node => node.remove())
    const strip = { left: 0, top: 0, width: 60, height: 1000 }
    const afterStrip = await raw(await sharp(after).extract(strip).toBuffer()), beforeStrip = await raw(await sharp(before).extract(strip).toBuffer())
    // 避开窄栏中轴上的实心导航按钮，采样底板留白。
    const at = (pixels, x) => [...pixels.subarray((250 * strip.width + x) * 4, (250 * strip.width + x) * 4 + 3)]
    const interior = at(afterStrip, strip.width / 2), original = at(beforeStrip, strip.width / 2)
    const change = interior.reduce((sum, value, i) => sum + value - original[i], 0)
    assert.ok(['light', 'century-blue'].includes(theme) ? change < -10 : change > 10, '侧栏实际像素随主题压暗或提亮，不再统一提白')
    const edge = at(afterStrip, strip.width - 1), originalEdge = at(beforeStrip, strip.width - 1)
    const edgeChange = edge.reduce((sum, value, i) => sum + Math.abs(value - originalEdge[i]), 0)
    assert.ok(edgeChange < Math.abs(change) / 2, '接缝处的底色逐渐淡出，不出现硬分界')
    const outside = { left: strip.width, top: 0, width: 1440 - strip.width, height: 1000 }
    assert.equal((await raw(await sharp(after).extract(outside).toBuffer())).equals(await raw(await sharp(before).extract(outside).toBuffer())), true, '窄栏之外画面逐像素保持不变')
    await page.locator('.app-sidebar .sidebar-compact-expand').click()
    await page.mouse.move(1000, 10)
    assert.deepEqual(await tint(), collapsedTint, '固定展开保留同一层渐隐底色')
    await page.locator('.app-sidebar [data-slot="sidebar-trigger"]').click()
    await page.mouse.move(1000, 10)
    await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-gap"]').getBoundingClientRect().width === 60)
    assert.deepEqual(await tint(), collapsedTint, '重新收起不改变渐隐底色')
    await page.evaluate(async () => { const { usePrefs } = await import('/src/shared/prefs/store.ts'); await usePrefs.getState().saveBackground(null) })
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-custom-background'))
    assert.equal((await tint()).content, 'none', '无背景图时保持原主题')
    console.log(`通过侧栏底色与边界 ${name}`)
    await context.close()
  }
  assert.deepEqual(errors, [])
  console.log(`侧栏背景与布局回归通过：${output}`)
} finally {
  await browser?.close()
  await server.close()
}
