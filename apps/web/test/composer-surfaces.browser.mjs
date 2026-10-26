/**
 * [INPUT]: 真实首页、普通/设计会话及侧栏，生产主题和隔离预览运行时。
 * [OUTPUT]: 验证浅色首页失焦边界清晰且聚焦增强、输入框整体浮雕/内部平整、侧栏平整及发送/模型/权限/选中/焦点状态。
 * [POS]: node apps/web/test/composer-surfaces.browser.mjs；不连接账号、模型或真实工作区。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
const require = createRequire(import.meta.url), { chromium } = require('playwright')
const root = fileURLToPath(new URL('..', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-composer-surfaces-'))
const css = readFileSync(join(root, 'src/app/emboss.css'), 'utf8')
const marker = css.indexOf('/* 输入区只由 composer-frame 承载浮雕')
assert.ok(marker >= 0)
const server = await createServer({ root, configFile: join(root, 'vite.config.ts'), cacheDir: join(output, 'vite-cache'), logLevel: 'error', server: { host: '127.0.0.1', port: 0 } })
let browser
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath)
  browser = await chromium.launch({ executablePath, headless: true })
  const page = await browser.newPage({ viewport: { width: 1280, height: 960 }, reducedMotion: 'reduce' })
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', route => /^https?:/.test(route.request().url()) && !route.request().url().startsWith(server.resolvedUrls.local[0]) ? route.abort() : route.continue())
  const open = (scene, theme) => page.goto(new URL(`/test/session-controls-preview.html?background&scene=${scene}&sidebar&devices&theme=${theme}`, server.resolvedUrls.local[0]).href)
  const frame = page.locator('.conversation-composer .composer-frame')
  const input = page.locator('textarea.composer-input')
  const send = page.locator('.composer-send')
  const shadow = locator => locator.evaluate(el => getComputedStyle(el).boxShadow)
  const background = locator => locator.evaluate(el => getComputedStyle(el).backgroundColor)
  const settle = async () => page.evaluate(() => Promise.all(document.getAnimations().filter(animation => animation.effect?.getComputedTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {}))))
  const flat = async locator => {
    for (const control of await locator.all()) assert.equal(await shadow(control), 'none', `内部控件不能凸起：${await control.getAttribute('class')}`)
  }
  for (const theme of ['century-blue', 'textured-gray']) for (const scene of ['home', 'session', 'design-session']) for (const width of [1280, 480]) {
    await page.setViewportSize({ width, height: 960 })
    await open(scene, theme)
    await frame.waitFor()
    await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme)
    await settle()
    const name = `${theme}-${scene}-${width}`
    assert.ok((await shadow(frame)).includes('inset'), '输入框只由整体外框承载浮雕')
    assert.equal(await shadow(page.locator('.composer-surface')), 'none')
    await flat(frame.locator('button'))
    for (const pseudo of ['::before', '::after']) {
      const metal = await send.evaluate((el, pseudo) => { const s = getComputedStyle(el, pseudo); return { content: s.content, background: s.backgroundImage } }, pseudo)
      assert.notEqual(metal.content, 'none', '发送保留原有彩色金属圈')
      assert.match(metal.background, /conic-gradient/, '金属反射和流光不属于浮雕阴影')
    }
    assert.equal(await send.isDisabled(), true)
    const disabledBackground = await background(send)
    await input.fill('平整按钮验收草稿')
    await settle()
    assert.equal(await send.isEnabled(), true)
    assert.ok(Number(await send.evaluate(el => getComputedStyle(el, '::before').opacity)) > 0, '可用发送按钮的金属圈可见')
    assert.notEqual(await background(send), disabledBackground, '发送可用状态应明显区分')
    await page.keyboard.press('Tab'); await send.focus()
    assert.equal(await send.evaluate(el => getComputedStyle(el).outlineWidth), '2px')
    assert.equal(await shadow(send), 'none')
    // 鼠标按下时也不恢复凸起/凹陷；移出后松开，避免真的提交草稿。
    await send.hover(); await page.mouse.down()
    assert.equal(await shadow(send), 'none')
    await page.mouse.move(width - 2, 2); await page.mouse.up()
    const permission = page.locator('.composer-permission')
    await permission.click()
    await page.getByRole('menuitemradio', { name: /^完全信任/ }).click()
    await page.locator('.composer-permission-menu').waitFor({ state: 'hidden' })
    await page.waitForFunction(() => document.querySelector('.composer-permission')?.getAttribute('data-mode') === 'bypassPermissions')
    assert.notEqual(await permission.evaluate(el => getComputedStyle(el).color), await input.evaluate(el => getComputedStyle(el).color), '完全信任保留警示色')
    assert.equal(await shadow(permission), 'none')
    await permission.click()
    await page.getByRole('menuitemradio', { name: /^按需确认/ }).click()
    await page.locator('.composer-permission-menu').waitFor({ state: 'hidden' })
    const model = page.locator('.composer-model')
    if (await model.isEnabled()) {
      await model.click()
      const menu = page.locator('.composer-model-menu[data-open]')
      await menu.waitFor()
      assert.equal(await shadow(model), 'none', '展开后模型入口仍平整')
      const menuBox = await menu.boundingBox()
      assert.ok(menuBox.x >= 0 && menuBox.x + menuBox.width <= width + 1)
      await page.keyboard.press('Escape')
      await menu.waitFor({ state: 'hidden' })
    } else assert.equal(await model.isDisabled(), true, '运行中的模型入口仍应禁用')
    if (width === 1280) {
      const sidebar = page.locator('.app-sidebar [data-slot="sidebar-inner"]')
      await flat(sidebar.locator('button,a'))
      const compose = sidebar.locator('.sidebar-compose')
      await page.keyboard.press('Tab'); await compose.focus()
      assert.equal(await compose.evaluate(el => getComputedStyle(el).outlineWidth), '2px')
      await compose.hover(); await page.mouse.down()
      assert.equal(await shadow(compose), 'none')
      await page.mouse.move(width - 2, 2); await page.mouse.up()
      const local = sidebar.getByRole('button', { name: '切换设备，当前为这台电脑' })
      await local.click()
      await page.getByRole('menuitemradio', { name: /Windows 工作站/ }).waitFor()
      assert.equal(await shadow(local), 'none')
      await page.keyboard.press('Escape')
      const row = sidebar.locator('.sidebar-session > [data-sidebar="menu-button"]').nth(1)
      await row.click({ modifiers: ['Shift'] })
      assert.equal(await row.evaluate(el => el.hasAttribute('data-selected')), true)
      assert.match(await shadow(row), /3px 0px 0px 0px inset$/, '多选只保留平面的主题色标记')
      await page.getByRole('button', { name: '取消', exact: true }).click()
    }
    await frame.locator('.composer-expand').click()
    await page.locator('.conversation-composer[data-expanded] .composer-frame').waitFor()
    await flat(frame.locator('button'))
    await frame.locator('.composer-expand').click()
    if (scene === 'home') {
      const modes = page.locator('.design-task-modes')
      await modes.getByRole('button', { name: '设计任务', exact: true }).click()
      assert.equal(await modes.getByRole('button', { name: '设计任务', exact: true }).getAttribute('aria-pressed'), 'true')
      await flat(modes.locator('button'))
      await flat(page.locator('.design-category-row button'))
      await modes.getByRole('button', { name: '普通任务', exact: true }).click()
    }
    await page.mouse.move(width - 2, 2)
    await page.evaluate(() => document.activeElement?.blur())
    await settle()
    assert.equal(await input.inputValue(), '平整按钮验收草稿', '控件操作不能丢失草稿')
    await page.screenshot({ path: join(output, `${name}.png`), animations: 'disabled' })
  }
  for (const width of [1280, 480]) for (const design of [false, true]) {
    await page.setViewportSize({ width, height: 960 })
    await open('home', 'light'); await frame.waitFor()
    if (design) await page.getByRole('button', { name: '设计任务', exact: true }).click()
    await input.focus(); await settle()
    const outline = () => frame.evaluate(el => { const s = getComputedStyle(el); return [s.borderColor, s.boxShadow] })
    const focused = await outline()
    assert.equal(await frame.evaluate(el => getComputedStyle(el).borderColor === getComputedStyle(el).getPropertyValue('--ring').trim()), true, '浅色外框沿用聚焦边框颜色')
    assert.match(focused[1], /0px 0px 0px 1px/, '浅色外框保留聚焦细环')
    const focusedBox = await frame.boundingBox()
    await page.screenshot({ path: join(output, `light-home-${design ? 'design' : 'normal'}-${width}-focus.png`), animations: 'disabled' })
    await page.evaluate(() => document.activeElement?.blur()); await settle()
    const blurred = await outline()
    assert.notEqual(blurred[0], focused[0], '失焦边框比聚焦时更轻')
    assert.equal(await frame.evaluate(el => getComputedStyle(el).borderColor === getComputedStyle(el).getPropertyValue('--border').trim()), false, '失焦不能退回原先过淡的默认边框')
    assert.doesNotMatch(blurred[1], /0px 0px 0px 1px/, '淡外圈只在聚焦时出现')
    assert.deepEqual(await frame.boundingBox(), focusedBox, '聚焦和失焦不能改变输入框尺寸与位置')
    assert.equal(await shadow(page.locator('.composer-surface')), 'none', '内层不能再叠一圈')
    await input.focus(); await settle()
    assert.deepEqual(await outline(), focused, '再次聚焦恢复加深边框和淡外圈')
    await page.evaluate(() => document.activeElement?.blur()); await settle()
    await page.screenshot({ path: join(output, `light-home-${design ? 'design' : 'normal'}-${width}-blur.png`), animations: 'disabled' })
  }
  for (const theme of ['light', 'dark']) {
    await page.setViewportSize({ width: 1280, height: 960 })
    await open('home', theme); await frame.waitFor()
    const sample = () => page.locator('.conversation-composer .composer-frame,.conversation-composer button,.app-sidebar button,.app-sidebar a').evaluateAll(elements => elements.map(el => { const s = getComputedStyle(el); return [s.boxShadow, s.backgroundColor, s.color, s.borderRadius] }))
    const setCss = async value => {
      await page.evaluate(value => { document.querySelector('style[data-vite-dev-id$="/app/emboss.css"]').textContent = value }, value)
      await settle()
    }
    await setCss(css.slice(0, marker)); const before = await sample()
    await setCss(css); assert.deepEqual(await sample(), before, '基础深浅主题不变')
  }
  assert.deepEqual(errors, [])
  console.log(`通过：双主题首页/会话/设计会话桌面与窄窗、整体浮雕/内部平整、发送/禁用/鼠标按下/焦点、权限/模型/侧栏菜单与多选、展开输入和任务切换、草稿保持及基础主题隔离。截图：${output}`)
} finally {
  await browser?.close()
  await server.close()
}
