/**
 * [INPUT]: 真实设计工作台、四种主题及隔离的本地壁纸偏好。
 * [OUTPUT]: 验证壁纸对齐与画布隔离；四主题及各页面的侧栏共用右缘渐隐的轻底色，取消通高硬边，悬停展开只留淡线和贴边短阴影，展开收起不跳色、不改占位。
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
const alpha = color => { const values = color.match(/[\d.]+/g)?.map(Number) ?? []; return values.length === 4 ? values[3] : 1 }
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
      await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-gap"]').getBoundingClientRect().width === 48)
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
      await sidebar.hover({ position: { x: 20, y: 450 } })
      await page.waitForFunction(() => document.querySelector('.app-sidebar[data-slot="sidebar-container"]')?.getBoundingClientRect().width >= 255)
      assert.equal(await state.getAttribute('data-state'), 'collapsed')
      assert.equal(await state.getAttribute('data-collapsible'), '')
      assert.equal((await gap.boundingBox()).width, 48, '悬停仍只占窄栏宽度')
      assert.deepEqual(await canvas.boundingBox(), original, '悬停不移动或缩放画布')
      await checkSidebarCap('hover')
      const edge = await sidebar.evaluate(node => {
        const css = getComputedStyle(node)
        return { width: css.borderRightWidth, color: css.borderRightColor, shadow: css.boxShadow }
      })
      assert.equal(edge.width, '1px')
      assert.notEqual(edge.shadow, 'none')
      if (withWallpaper) {
        assert.ok(alpha(edge.color) > .03 && alpha(edge.color) <= .08, '壁纸下悬停侧栏保留淡分界，不使用不透明硬竖线')
        const shadow = [...edge.shadow.matchAll(/(-?[\d.]+)px/g)].map(match => Number(match[1]))
        assert.ok(shadow.length === 4 && shadow[0] <= 4 && shadow[2] <= 12 && shadow[3] < 0, '阴影贴近边缘收窄，不铺成通高灰带')
        await page.screenshot({ path: join(output, `${name}-hover-soft-edge.png`), animations: 'disabled' })
      }
      // 探针覆盖整个工作区，确保位于悬停侧栏下方，不依赖对话栏与画布的左右停靠顺序。
      await canvas.evaluate(node => {
        const probe = document.createElement('div')
        probe.dataset.sidebarColorProbe = ''
        probe.style.cssText = 'position:absolute;inset:0;z-index:1;pointer-events:none;background:rgb(240,20,50)'
        node.closest('.session-workspace').append(probe)
      })
      const red = await inner.screenshot({ path: join(output, `${name}-red-underlay.png`), animations: 'disabled' })
      const beforeProbe = await page.locator('[data-sidebar-color-probe]').evaluate(node => getComputedStyle(node).backgroundColor)
      await page.locator('[data-sidebar-color-probe]').evaluate(node => { node.style.backgroundColor = 'rgb(10,50,240)' })
      const blue = await inner.screenshot({ path: join(output, `${name}-blue-underlay.png`), animations: 'disabled' })
      assert.notEqual(await page.locator('[data-sidebar-color-probe]').evaluate(node => getComputedStyle(node).backgroundColor), beforeProbe)
      assert.equal((await raw(red)).equals(await raw(blue)), true, '画布变红或变蓝，侧栏的每一个像素均不变')
      // 壁纸不能越过侧栏边界，侧栏外的颜色探针必须原样可见。
      const probeBounds = await page.locator('[data-sidebar-color-probe]').boundingBox()
      assert.ok(probeBounds.x < (await sidebar.boundingBox()).width, '颜色探针确实延伸到悬停侧栏下方')
      const sample = await sharp(await page.screenshot({ animations: 'disabled' })).extract({ left: Math.floor(probeBounds.x + probeBounds.width * .75), top: Math.floor(probeBounds.y + probeBounds.height / 2), width: 1, height: 1 }).raw().toBuffer()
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
  for (const theme of ['light', 'dark', 'century-blue', 'textured-gray']) for (const scene of ['home', 'session']) {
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
    const strip = { left: 0, top: 0, width: 48, height: 1000 }
    const afterStrip = await raw(await sharp(after).extract(strip).toBuffer()), beforeStrip = await raw(await sharp(before).extract(strip).toBuffer())
    const at = (pixels, x) => [...pixels.subarray((500 * 48 + x) * 4, (500 * 48 + x) * 4 + 3)]
    const interior = at(afterStrip, 24), original = at(beforeStrip, 24)
    const change = interior.reduce((sum, value, i) => sum + value - original[i], 0)
    assert.ok(['light', 'century-blue'].includes(theme) ? change < -10 : change > 10, '侧栏实际像素随主题压暗或提亮，不再统一提白')
    const edge = at(afterStrip, 47), originalEdge = at(beforeStrip, 47)
    const edgeChange = edge.reduce((sum, value, i) => sum + Math.abs(value - originalEdge[i]), 0)
    assert.ok(edgeChange < Math.abs(change) / 2, '接缝处的底色逐渐淡出，不出现硬分界')
    const outside = { left: 48, top: 0, width: 1392, height: 1000 }
    assert.equal((await raw(await sharp(after).extract(outside).toBuffer())).equals(await raw(await sharp(before).extract(outside).toBuffer())), true, '窄栏之外画面逐像素保持不变')
    await page.locator('.app-sidebar[data-slot="sidebar-container"]').hover({ position: { x: 20, y: 450 } })
    await page.waitForFunction(() => document.querySelector('.app-sidebar[data-slot="sidebar-container"]')?.getBoundingClientRect().width >= 255)
    assert.deepEqual(await tint(), collapsedTint, '悬停展开保留同一层渐隐底色')
    await page.locator('.app-sidebar [data-slot="sidebar-trigger"]').click()
    await page.mouse.move(1000, 10)
    assert.deepEqual(await tint(), collapsedTint, '固定展开保留同一层渐隐底色')
    await page.locator('.app-sidebar [data-slot="sidebar-trigger"]').click()
    await page.mouse.move(1000, 10)
    await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-gap"]').getBoundingClientRect().width === 48)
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
