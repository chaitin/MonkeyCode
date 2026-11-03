/**
 * [INPUT]: 真实下拉验收页、生产样式及本机 Chromium。
 * [OUTPUT]: 验证浏览器菜单按内容撑宽且不折行；验证冰川蓝/质感灰的按钮、列表、选中/禁用/焦点及真实定位在尺寸上一致；磨砂灰保留凸起阴影，冰川蓝用实色细线且不能有模糊半径。图片容器输入框的模型名和比例入口保持平整。
 * [POS]: node apps/web/test/dropdowns.browser.mjs；加 --browser-menu-only 仅验收浏览器菜单；截图保存到临时目录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
const require = createRequire(import.meta.url)
const { createServer } = require('vite')
const { chromium } = require('playwright')
const web = fileURLToPath(new URL('../', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-dropdowns-'))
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
  const style = locator => locator.evaluate(el => { const s = getComputedStyle(el); return { background: s.backgroundColor, shadow: s.boxShadow, radius: s.borderRadius, color: s.color, outline: s.outlineStyle, outlineWidth: s.outlineWidth } })
  const settle = async locator => {
    await locator.waitFor({ state: 'visible' })
    await locator.evaluate(async el => { await Promise.all(el.getAnimations().map(a => a.finished.catch(() => {}))) })
  }
  const bounds = async locator => { const box = await locator.boundingBox(); assert.ok(box); return box }
  const contained = async locator => {
    const box = await bounds(locator)
    const viewport = page.viewportSize()
    assert.ok(box.x >= -1 && box.x + box.width <= viewport.width + 1, `浮层横向不能越界：${JSON.stringify(box)}`)
    assert.ok(box.y >= -1 && box.y + box.height <= viewport.height + 1, `浮层纵向不能越界：${JSON.stringify(box)}`)
    return box
  }
  const close = async () => {
    await page.keyboard.press('Escape')
    await page.locator('[data-slot="select-content"][data-open], [data-slot="dropdown-menu-content"][data-open]').waitFor({ state: 'hidden' })
  }
  const shapes = new Map()
  const blurry = shadow => shadow !== 'none' && shadow.split(/,(?![^()]*\))/).some(layer => {
    const lengths = [...layer.matchAll(/-?\d+(?:\.\d+)?px/g)].map(match => Number.parseFloat(match[0]))
    return lengths.length >= 3 && lengths[2] > 0
  })
  let activeTheme
  const sameShape = async (locator, label, width) => {
    const current = await locator.evaluate(el => {
      const s = getComputedStyle(el)
      return {
        geometry: { width: s.width, height: s.height, radius: s.borderRadius, border: s.borderWidth, padding: s.padding, fontSize: s.fontSize, fontWeight: s.fontWeight, lineHeight: s.lineHeight, opacity: s.opacity },
        shadow: s.boxShadow,
        background: s.backgroundColor,
      }
    })
    const key = `${width}:${label}`
    const reference = shapes.get(key)
    if (reference) {
      assert.deepEqual(current.geometry, reference.geometry, `${label} 两主题的尺寸、圆角和间距应完全一致`)
      if (activeTheme === 'century-blue') assert.equal(blurry(current.shadow), false, `${label} 冰川蓝不能再用模糊阴影`)
      assert.notEqual(current.background, reference.background, `${label} 应保留各自主题底色`)
    } else shapes.set(key, current)
  }
  const browserMenuOnly = process.argv.includes('--browser-menu-only')
  if (!browserMenuOnly) for (const width of [1000, 360]) for (activeTheme of ['textured-gray', 'century-blue']) {
    await page.setViewportSize({ width, height: 760 })
    await page.goto(new URL(`/test/dropdown-preview.html?theme=${activeTheme}`, server.resolvedUrls.local[0]).href)
    const trigger = page.getByRole('combobox', { name: '默认选择框', exact: true })
    await trigger.waitFor()
    await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, activeTheme)
    const raised = await style(trigger)
    await sameShape(trigger, '下拉按钮', width)
    assert.equal(raised.radius, '14px')
    if (activeTheme === 'century-blue') {
      assert.equal(blurry(raised.shadow), false, '冰川蓝下拉入口不能用模糊阴影')
      assert.notEqual(raised.shadow, 'none', '冰川蓝下拉入口仍要有实线边')
    } else assert.equal(raised.shadow.split(/,(?![^()]*\))/).filter(s => !s.includes('inset')).length, 2, '下拉入口必须有外阴影')
    await trigger.focus()
    assert.equal((await style(trigger)).outlineWidth, '2px', '键盘聚焦可见')
    await trigger.click()
    const popup = page.locator('[data-slot="select-content"][data-open]')
    await settle(popup)
    let t = await bounds(trigger)
    let p = await contained(popup)
    assert.equal(await popup.getAttribute('data-align-trigger'), 'false', '列表不能盖在当前按钮上')
    assert.ok(p.y >= t.y + t.height + 2 && p.y <= t.y + t.height + 8, '普通列表应贴按钮下方')
    assert.ok(Math.abs(p.x - t.x) <= 1, '普通列表应左侧对齐')
    assert.ok(Math.abs(p.width - t.width) <= 1, '选择列表应沿用按钮宽度')
    const menuStyle = await style(popup)
    await sameShape(popup, '选择列表', width)
    assert.equal(menuStyle.radius, '10px')
    assert.ok(!menuStyle.shadow.includes('inset'), '列表不能沿用凸起卡片高光')
    const selected = popup.getByRole('option', { name: '近 30 天', exact: true })
    assert.equal(await selected.getAttribute('aria-selected'), 'true')
    assert.notEqual((await style(selected)).background, menuStyle.background)
    await sameShape(selected, '选中项', width)
    await page.screenshot({ path: join(output, `${activeTheme}-select-${width}.png`), fullPage: true })
    await popup.getByRole('option', { name: '近 7 天', exact: true }).click()
    assert.ok((await trigger.innerText()).includes('近 7 天'))
    await popup.waitFor({ state: 'hidden' })
    await page.waitForFunction(el => document.activeElement === el, await trigger.elementHandle(), { timeout: 5000 })

    const media = page.getByRole('combobox', { name: '媒体选择框', exact: true })
    assert.deepEqual(await style(media), { ...raised, outline: 'none', outlineWidth: (await style(media)).outlineWidth }, '媒体下拉与表单下拉皮肤一致')
    await media.click(); await settle(popup); await contained(popup)
    assert.equal((await style(popup)).background, menuStyle.background)
    await close()
    const disabled = page.getByRole('combobox', { name: '禁用下拉', exact: true })
    assert.equal(await disabled.isDisabled(), true)
    await disabled.evaluate(el => el.click())
    assert.equal(await popup.count(), 0)

    const scrolling = page.getByRole('combobox', { name: '滚动容器下拉', exact: true })
    await scrolling.click(); await settle(popup)
    t = await bounds(scrolling); p = await contained(popup)
    assert.ok(p.y >= t.y + t.height + 2)
    await page.locator('[data-test-scroll]').evaluate(el => el.scrollTop = 20)
    await page.waitForFunction(() => {
      const trigger = document.querySelector('[aria-label="滚动容器下拉"]')
      const popup = document.querySelector('[data-slot="select-content"][data-open]')
      if (!trigger || !popup) return false
      return Math.abs(popup.getBoundingClientRect().top - trigger.getBoundingClientRect().bottom - 4) < 2
    }, null, { timeout: 5000 }).catch(async error => {
      await page.screenshot({ path: join(output, `${activeTheme}-scroll-failure-${width}.png`), fullPage: true })
      const details = await page.locator('[aria-label="滚动容器下拉"], [data-slot="select-content"]').evaluateAll(elements => elements.map(el => ({ slot: el.getAttribute('data-slot'), open: el.hasAttribute('data-open'), side: el.getAttribute('data-side'), box: el.getBoundingClientRect().toJSON() })))
      throw new Error(`滚动后定位异常：${JSON.stringify(details)}；截图：${output}`, { cause: error })
    })
    await contained(popup); await close()

    const bottom = page.getByRole('combobox', { name: '底部下拉', exact: true })
    await bottom.click(); await settle(popup)
    t = await bounds(bottom); p = await contained(popup)
    assert.ok(p.y + p.height <= t.y - 2, '底部空间不足时必须向上翻转，不遮住按钮')
    assert.ok(p.height <= 320)
    await popup.evaluate(el => { el.scrollTop = el.scrollHeight })
    await page.getByRole('option', { name: '列表选项 40', exact: true }).click()
    assert.ok((await bottom.innerText()).includes('列表选项 40'))

    const menuTrigger = page.getByRole('button', { name: '工具栏下拉', exact: true })
    assert.equal((await style(menuTrigger)).background, raised.background)
    await menuTrigger.click()
    const menu = page.locator('[data-slot="dropdown-menu-content"][data-open]')
    await settle(menu); await contained(menu)
    await sameShape(menu, '菜单列表', width)
    assert.equal((await style(menu)).radius, menuStyle.radius)
    assert.equal((await style(menu)).background, menuStyle.background)
    await menu.getByRole('menuitem', { name: '更多格式' }).hover()
    const sub = page.locator('[data-slot="dropdown-menu-sub-content"][data-open]')
    await settle(sub); await contained(sub)
    assert.equal((await style(sub)).background, menuStyle.background)
    await sameShape(sub, '子菜单', width)
    const danger = await style(menu.getByRole('menuitem', { name: '删除', exact: true }))
    assert.notEqual(danger.color, menuStyle.color, '删除等危险操作仍应保留警示色')
    await page.screenshot({ path: join(output, `${activeTheme}-submenu-${width}.png`), fullPage: true })
    await page.keyboard.press('Escape'); await close()

    await page.getByRole('button', { name: '打开设置弹窗', exact: true }).click()
    const modalTrigger = page.getByRole('combobox', { name: '设置弹窗下拉', exact: true })
    await modalTrigger.click(); await settle(popup); await contained(popup)
    t = await bounds(modalTrigger); p = await bounds(popup)
    assert.ok(p.y >= t.y + t.height + 2 || p.y + p.height <= t.y - 2, '模态内长列表不能覆盖触发按钮')
    await close(); await page.keyboard.press('Escape')

    await page.getByRole('button', { name: '打开原生顶层', exact: true }).click()
    const nativeTrigger = page.getByRole('combobox', { name: '顶层媒体下拉', exact: true })
    await nativeTrigger.click(); await settle(popup); await contained(popup)
    assert.equal(await popup.evaluate(el => Boolean(el.closest('[popover]:popover-open'))), true, '顶层容器中的列表必须留在同一顶层子树')
    await popup.getByRole('option', { name: '今天', exact: true }).click()
    assert.ok((await nativeTrigger.innerText()).includes('今天'))
    await page.getByRole('button', { name: '顶层菜单', exact: true }).click()
    await settle(menu); await contained(menu)
    assert.equal(await menu.evaluate(el => Boolean(el.closest('[popover]:popover-open'))), true)
    await menu.getByRole('menuitem', { name: '保存', exact: true }).click()
    await page.getByRole('button', { name: '关闭原生顶层', exact: true }).click()

    const imageTrigger = page.locator('button.design-image-model')
    await imageTrigger.evaluate(el => el.scrollIntoView({ block: 'center' }))
    const imageTriggerStyle = await style(imageTrigger)
    assert.equal(imageTriggerStyle.background, 'rgba(0, 0, 0, 0)', '图片容器输入框的模型入口保持平整，不再做成凸起胶囊')
    assert.equal(imageTriggerStyle.shadow, 'none')
    assert.equal(imageTriggerStyle.radius, '7px')
    const hoverColor = await page.evaluate(() => {
      const probe = document.createElement('div')
      probe.style.backgroundColor = 'var(--emboss-hover)'
      document.body.appendChild(probe)
      const color = getComputedStyle(probe).backgroundColor
      probe.remove()
      return color
    })
    await imageTrigger.hover()
    const hovered = await style(imageTrigger)
    assert.equal(hovered.background, hoverColor, '悬停铺实色浅底，不用和纸面同色的 muted')
    assert.equal(hovered.shadow, 'none', '悬停不能把凸起阴影加回来')
    assert.notEqual(hovered.background, raised.background)
    await imageTrigger.click()
    const imageMenu = page.getByRole('dialog', { name: '选择图片模型', exact: true })
    await settle(imageMenu); await contained(imageMenu)
    assert.equal((await style(imageMenu)).background, menuStyle.background)
    await sameShape(imageMenu, '自定义模型列表', width)
    await imageMenu.getByRole('button', { name: '图片模型二', exact: true }).click()
    assert.ok((await imageTrigger.innerText()).includes('图片模型二'))
    const imageSettingsTrigger = page.locator('button.design-image-settings-trigger')
    const imageSettingsStyle = await style(imageSettingsTrigger)
    assert.equal(imageSettingsStyle.background, 'rgba(0, 0, 0, 0)', '比例入口同样保持平整')
    assert.equal(imageSettingsStyle.shadow, 'none')
    assert.equal(imageSettingsStyle.radius, '7px')
    await imageSettingsTrigger.click()
    const expandedSettings = await style(imageSettingsTrigger)
    assert.equal(expandedSettings.background, hoverColor, '展开时铺实色浅底')
    assert.equal(expandedSettings.shadow, 'none', '展开不能把凸起阴影加回来')
    const imageSettings = page.getByRole('dialog', { name: '图片生成设置', exact: true })
    await settle(imageSettings); await contained(imageSettings)
    assert.equal((await style(imageSettings)).radius, menuStyle.radius)
    await imageSettingsTrigger.click()

    for (const theme of ['light', 'dark']) {
      await page.locator(`[data-test-theme="${theme}"]`).click()
      await trigger.click(); await settle(popup)
      assert.equal(await popup.getAttribute('data-align-trigger'), 'true', `${theme} 保留原有选项对齐模式`)
      assert.notEqual((await style(popup)).radius, '10px', `${theme} 不套用浮雕主题的菜单皮肤`)
      await close()
    }
  }
  for (const width of [360, 1000]) for (const label of ['导入本机 Cookie', 'Import local cookies']) {
    await page.setViewportSize({ width, height: 760 })
    await page.goto(new URL(`/test/dropdown-preview.html?browser-menu&theme=light&label=${encodeURIComponent(label)}`, server.resolvedUrls.local[0]).href)
    const more = page.getByRole('button', { name: '更多', exact: true })
    await more.click()
    const menu = page.locator('[data-slot="dropdown-menu-content"][data-open]')
    await settle(menu)
    const box = await contained(menu)
    assert.ok(box.width >= 192, '浏览器菜单至少 192px，不能沿用图标按钮宽度')
    const triggerBox = await bounds(more)
    assert.ok(Math.abs(box.x + box.width - triggerBox.x - triggerBox.width) <= 1, '菜单保持右侧对齐')
    const rows = await menu.getByRole('menuitem').evaluateAll(items => items.map(item => {
      const range = document.createRange()
      range.selectNodeContents(item)
      return { lines: range.getClientRects().length, fits: item.scrollWidth <= item.clientWidth }
    }))
    assert.equal(rows.length, 4)
    assert.ok(rows.every(row => row.lines === 1 && row.fits), '所有选项必须完整单行显示，不能折行或截断')
    await page.screenshot({ path: join(output, `browser-menu-${width}-${label.startsWith('Import') ? 'en' : 'zh'}.png`) })
    await menu.getByRole('menuitem', { name: '刷新', exact: true }).click()
    await menu.waitFor({ state: 'hidden' })
  }
  assert.deepEqual(errors, [], '验收页不能出现运行时错误')
  console.log(`浏览器菜单通过：中英文标签、桌面/窄窗、右侧对齐、完整单行与点击关闭。截图：${output}`)
  if (!browserMenuOnly) console.log(`通过：冰川蓝/质感灰尺寸、圆角和间距一致，冰川蓝不再使用模糊阴影；真实表单/媒体/自定义模型、菜单及子菜单、桌面/窄窗口、边缘翻转、滚动、长列表、模态、顶层与焦点正常，基础主题保持不变。截图：${output}`)
} finally {
  await browser?.close()
  await server.close()
}
