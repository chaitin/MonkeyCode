/**
 * [INPUT]: 真实画布组件、生产 CSS、本地隔离运行时及本机 Chromium。
 * [OUTPUT]: 验证工具条底板轻阴影、内部按钮平整、悬停/选中/焦点、菜单定位与主工具交互。
 * [POS]: node apps/web/test/canvas-toolbars.browser.mjs；截图保存到临时目录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
const require = createRequire(import.meta.url)
const { createServer } = require('vite')
const { chromium } = require('playwright')
const web = fileURLToPath(new URL('../', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-canvas-toolbars-'))
const css = readFileSync(join(web, 'src/app/emboss.css'), 'utf8')
const marker = css.indexOf('/* 画布工具条只让整块底板浮起')
assert.ok(marker >= 0)
const previousCss = css.slice(0, marker)
const server = await createServer({ root: web, configFile: join(web, 'vite.config.ts'), cacheDir: join(output, 'vite-cache'), logLevel: 'error', server: { host: '127.0.0.1', port: 0 } })
let browser
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '没有可用的本机 Chromium')
  browser = await chromium.launch({ executablePath, headless: true })
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/fonts/fonts.css', route => route.fulfill({ contentType: 'text/css', body: '' }))
  const openMenu = page.locator('[data-slot="dropdown-menu-content"][data-open]')
  const styles = locator => locator.evaluate(el => { const s = getComputedStyle(el); return { background: s.backgroundColor, shadow: s.boxShadow, radius: s.borderRadius, color: s.color, outline: s.outlineStyle, outlineWidth: s.outlineWidth } })
  const setCss = async value => {
    await page.evaluate(value => {
      const style = document.querySelector('style[data-vite-dev-id$="/app/emboss.css"]')
      if (!style) throw new Error('找不到生产主题样式')
      style.textContent = value
    }, value)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  }
  const closeMenu = async () => { await page.keyboard.press('Escape'); await openMenu.waitFor({ state: 'hidden' }) }
  const contained = async locator => {
    const box = await locator.boundingBox(), viewport = page.viewportSize()
    assert.ok(box && box.x >= -1 && box.y >= -1 && box.x + box.width <= viewport.width + 1 && box.y + box.height <= viewport.height + 1, '工具条和菜单不能超出窗口')
    return box
  }
  const anchor = async () => page.evaluate(() => {
    const result = {}
    for (const name of ['.design-canvas-global-toolbar', '.design-canvas-navigation', '.design-canvas-image-toolbar', '.design-canvas-editing-toolbar']) {
      const el = document.querySelector(name)
      if (!el) continue
      const s = getComputedStyle(el)
      result[name] = name === '.design-canvas-navigation' ? { position: s.position, top: s.top, right: s.right }
        : name === '.design-canvas-global-toolbar' ? { position: s.position, bottom: s.bottom, left: s.left }
        : { position: s.position, top: el.style.top, left: el.style.left }
    }
    return result
  })
  for (const theme of ['century-blue', 'textured-gray']) for (const width of [1200, 480]) {
    await page.setViewportSize({ width, height: 820 })
    await page.goto(new URL(`/test/canvas-toolbar-preview.html?theme=${theme}`, server.resolvedUrls.local[0]).href)
    const globalBar = page.getByRole('toolbar', { name: '画布工具', exact: true })
    const contextualBar = page.locator('.design-canvas-image-toolbar')
    const navigation = page.getByRole('toolbar', { name: '画布导航', exact: true })
    await contextualBar.waitFor()
    await page.locator('.design-canvas-node img').first().waitFor()
    await page.waitForFunction(() => document.querySelector('.design-canvas-node img')?.complete)
    // 原有图片输入框展开时会覆盖底部工具条；用真实 H 快捷键收起，不改夹具或生产定位。
    await page.locator('.design-canvas-viewport').focus()
    await page.keyboard.press('h')
    await page.waitForFunction(() => document.querySelector('.design-global-tool-picker')?.textContent?.includes('移动'))
    await page.mouse.move(0, 0)
    await setCss(previousCss)
    const beforeAnchor = await anchor()
    if (width === 1200) await page.screenshot({ path: join(output, `${theme}-before.png`), fullPage: true })
    const picker = page.locator('.design-global-tool-picker')
    await picker.click(); await openMenu.waitFor()
    const previousMenuStyle = await styles(openMenu)
    await closeMenu()
    await picker.evaluate(el => el.blur())
    await page.mouse.move(0, 0)
    await setCss(css)
    assert.deepEqual(await anchor(), beforeAnchor, '视觉调整不能改动工具条的锚点与展开位置')
    for (const bar of [globalBar, contextualBar, navigation]) {
      await contained(bar)
      const surface = await styles(bar)
      assert.equal(surface.radius, '12px')
      assert.ok(surface.shadow !== 'none' && !surface.shadow.includes('inset'), '只有底板保留单层轻阴影')
      for (const button of await bar.locator('button:not(.design-help-panel button)').all()) assert.equal((await styles(button)).shadow, 'none', '工具条内部按钮不能再单独凸起')
    }
    const material = globalBar.getByRole('button', { name: '素材', exact: true })
    const idle = await styles(material)
    assert.equal(idle.background, 'rgba(0, 0, 0, 0)')
    await material.hover()
    assert.notEqual((await styles(material)).background, idle.background, '悬停应有浅底反馈')
    assert.equal((await styles(material)).shadow, 'none')
    await page.mouse.move(0, 0)
    await page.keyboard.press('Tab')
    await material.focus()
    assert.equal((await styles(material)).outlineWidth, '2px', '键盘焦点必须保留')
    await material.evaluate(el => el.blur())
    assert.notEqual((await styles(picker)).background, idle.background, '当前工具用淡色底区分')
    await picker.click(); await openMenu.waitFor()
    assert.deepEqual(await styles(openMenu), previousMenuStyle, '浮层仍沿用已验收的菜单样式')
    await contained(openMenu)
    assert.equal((await styles(picker)).shadow, 'none', '下拉展开后也不能恢复凸起')
    await openMenu.getByRole('menuitem', { name: '选择', exact: true }).click()
    await page.waitForFunction(() => document.querySelector('.design-global-tool-picker')?.textContent?.includes('选择'))
    await page.locator('.design-canvas-viewport').focus()
    await page.keyboard.press('h')
    await page.waitForFunction(() => document.querySelector('.design-global-tool-picker')?.textContent?.includes('移动'))
    const minimap = navigation.getByRole('button', { name: '小地图', exact: true })
    await minimap.click()
    assert.equal(await minimap.getAttribute('aria-pressed'), 'true')
    assert.notEqual((await styles(minimap)).background, idle.background)
    assert.equal((await styles(minimap)).shadow, 'none')
    await minimap.click()
    const zoom = navigation.getByRole('button', { name: /^缩放，当前/ })
    await zoom.click(); await openMenu.waitFor(); await contained(openMenu)
    await openMenu.getByRole('menuitem', { name: '缩放至 100%', exact: true }).click()
    await page.waitForFunction(() => document.querySelector('.design-navigation-zoom')?.textContent?.includes('100%'))
    await zoom.click(); await openMenu.waitFor()
    await openMenu.getByRole('menuitem', { name: '合适', exact: true }).click()
    await contextualBar.waitFor()
    const more = contextualBar.getByRole('button', { name: '更多容器操作', exact: true })
    await more.click(); await openMenu.waitFor(); await contained(openMenu)
    const danger = await styles(openMenu.getByRole('menuitem', { name: '删除', exact: true }))
    assert.notEqual(danger.color, (await styles(openMenu)).color, '危险操作保留红色提示')
    // 菜单会把焦点放在原有透明度滑块上；重复点击入口收起，不提交危险操作。
    await more.click(); await openMenu.waitFor({ state: 'hidden' })
    await page.mouse.move(0, 0)
    await page.evaluate(() => document.activeElement?.blur())
    await page.screenshot({ path: join(output, `${theme}-after-${width}.png`), fullPage: true })
    if (width === 1200) {
      await page.locator('.design-canvas-viewport').focus(); await page.keyboard.press('c')
      const confirmation = contextualBar.locator('.design-crop-confirm')
      await confirmation.waitFor()
      assert.notEqual((await styles(confirmation)).background, idle.background, '裁剪确认保留实心主色')
      assert.equal((await styles(confirmation)).shadow, 'none')
      const ratio = contextualBar.getByRole('button', { name: '裁剪比例', exact: true })
      await ratio.click(); await openMenu.waitFor(); await contained(openMenu)
      assert.equal((await styles(ratio)).shadow, 'none')
      await closeMenu()
      await page.locator('.design-canvas-viewport').focus(); await page.keyboard.press('p')
      assert.equal(await confirmation.isDisabled(), true, '未闭合钢笔路径不能提交')
      assert.equal((await styles(confirmation)).shadow, 'none')
      assert.ok(Number(await confirmation.evaluate(el => getComputedStyle(el).opacity)) < 1, '禁用反馈保留')
    }
  }
  for (const theme of ['century-blue', 'textured-gray']) {
    await page.setViewportSize({ width: 1200, height: 820 })
    await page.goto(new URL(`/test/canvas-toolbar-preview.html?theme=${theme}&kind=html`, server.resolvedUrls.local[0]).href)
    const htmlBar = page.locator('.design-canvas-editing-toolbar')
    await htmlBar.waitFor(); await contained(htmlBar)
    assert.equal((await styles(htmlBar)).radius, '12px')
    for (const button of await htmlBar.locator('button').all()) assert.equal((await styles(button)).shadow, 'none')
  }
  for (const theme of ['light', 'dark']) {
    await page.goto(new URL(`/test/canvas-toolbar-preview.html?theme=${theme}`, server.resolvedUrls.local[0]).href)
    const bars = page.locator('.design-canvas-global-toolbar,.design-canvas-image-toolbar,.design-canvas-navigation-bar')
    await page.locator('.design-canvas-image-toolbar').waitFor()
    await setCss(previousCss)
    const before = await Promise.all((await bars.all()).map(styles))
    await setCss(css)
    assert.deepEqual(await Promise.all((await bars.all()).map(styles)), before, '基础深浅主题不应被修改')
  }
  assert.deepEqual(errors, [], '真实画布不能出现运行时错误')
  console.log(`通过：双主题桌面/窄栏、图片/HTML 工具条、单层底板、平按钮、悬停/选中/焦点、工具切换/小地图/缩放、菜单/危险操作和定位保持，基础主题不变。截图：${output}`)
} finally {
  await browser?.close()
  await server.close()
}
