/**
 * [INPUT]: 真实首页、普通/设计会话及侧栏，生产主题和隔离预览运行时。
 * [OUTPUT]: 验证浅色首页边界、动态壁纸下输入区承托/单层底色/聚焦/展开/草稿、命令与文件候选浮层定位，以及浮雕主题内部平整和控件状态。冰川蓝创建任务输入框常驻淡实色边，悬浮和输入时加深，不恢复外圈阴影。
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
import sharp from 'sharp'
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
    const frameShadow = await shadow(frame)
    if (theme === 'century-blue' && scene === 'home') {
      const readEdge = () => frame.evaluate(el => {
        const probe = document.createElement('span')
        probe.style.color = 'oklch(0.90 0.004 250)'
        document.body.append(probe)
        const rest = getComputedStyle(probe).color
        probe.style.color = 'oklch(0.86 0.006 250)'
        const active = getComputedStyle(probe).color
        probe.remove()
        const s = getComputedStyle(el)
        return { width: s.borderTopWidth, style: s.borderTopStyle, shadow: s.boxShadow, color: s.borderTopColor, rest, active }
      })
      await input.evaluate(el => el.blur())
      const edge = await readEdge()
      assert.equal(edge.width, '1px', '创建任务输入框要有一条细边')
      assert.equal(edge.style, 'solid', '创建任务输入框的边要是实色')
      assert.equal(edge.shadow, 'none', '创建任务输入框不要再在外面套一圈影')
      assert.equal(edge.color, edge.rest, '创建任务输入框静止时只要很淡的边')
      await frame.hover()
      const hovered = await readEdge()
      assert.equal(hovered.color, hovered.active, '鼠标放在创建任务输入框上时边要深一档')
      await page.mouse.move(2, 2)
      const rested = await readEdge()
      assert.equal(rested.color, rested.rest, '鼠标离开后创建任务输入框回到淡边')
      await input.focus()
      const focused = await readEdge()
      assert.equal(focused.color, focused.active, '点进创建任务输入框时边要深一档')
      await input.evaluate(el => el.blur())
      const blurred = await readEdge()
      assert.equal(blurred.color, blurred.rest, '点到外面后创建任务输入框回到淡边')
    } else if (theme === 'century-blue') {
      assert.notEqual(frameShadow, 'none', '冰川蓝输入框外框要有实线')
      assert.equal(frameShadow.split(/,(?![^()]*\))/).some(layer => {
        const lengths = [...layer.matchAll(/-?\d+(?:\.\d+)?px/g)].map(match => Number.parseFloat(match[0]))
        return lengths.length >= 3 && lengths[2] > 0
      }), false, '冰川蓝输入框不能用模糊浮雕')
    } else assert.ok(frameShadow.includes('inset'), '输入框只由整体外框承载浮雕')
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
    await page.waitForFunction(() => document.querySelector('.composer-permission')?.getAttribute('data-mode') === 'bypassPermissions')
    assert.notEqual(await permission.evaluate(el => getComputedStyle(el).color), await input.evaluate(el => getComputedStyle(el).color), '完全信任保留警示色')
    assert.equal(await shadow(permission), 'none')
    await permission.click()
    await page.waitForFunction(() => document.querySelector('.composer-permission')?.getAttribute('data-mode') === 'auto')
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
  const pixels = Buffer.alloc(64 * 128 * 3)
  for (let y = 0; y < 128; y++) for (let x = 0; x < 64; x++) {
    const color = (Math.floor(x / 16) + Math.floor(y / 16) + Math.floor(y / 64)) % 2 ? [246, 218, 229] : [204, 231, 245]
    pixels.set(color, (y * 64 + x) * 3)
  }
  const gif = await sharp(pixels, { raw: { width: 64, height: 128, channels: 3, pageHeight: 64 } }).gif({ loop: 0, delay: [160, 160] }).toBuffer()
  assert.equal((await sharp(gif, { animated: true }).metadata()).pages, 2)
  const wallpaper = await page.evaluate(async bytes => {
    const { saveWallpaper } = await import('/src/shared/theme/wallpaper-store.ts')
    return saveWallpaper('image', new Blob([new Uint8Array(bytes)], { type: 'image/gif' }))
  }, [...gif])
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const paint = locator => locator.evaluate(el => {
    const css = getComputedStyle(el), canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = css.backgroundColor; ctx.fillRect(0, 0, 1, 1)
    return { alpha: ctx.getImageData(0, 0, 1, 1).data[3] / 255, border: css.borderColor, shadow: css.boxShadow }
  })
  for (const theme of ['light', 'dark', 'century-blue', 'textured-gray']) for (const scene of ['home', 'session', 'design-session']) for (const width of [1280, 480]) {
    await page.setViewportSize({ width, height: 960 })
    await open(scene, theme); await frame.waitFor()
    await page.evaluate(async image => {
      const { usePrefs } = await import('/src/shared/prefs/store.ts')
      usePrefs.setState({ customBackground: { image, opacity: 25, blur: 3, x: 50, y: 50 } })
    }, wallpaper)
    await page.waitForFunction(() => document.querySelector('.theme-background > img')?.naturalWidth === 64)
    const surface = page.locator('.composer-surface')
    const owner = scene === 'session' ? surface : frame
    const other = scene === 'session' ? frame : surface
    await input.fill('动态壁纸上的草稿')
    for (const opacity of [0, 25, 100]) {
      await page.evaluate(async opacity => {
        const { usePrefs } = await import('/src/shared/prefs/store.ts')
        usePrefs.setState(state => ({ customBackground: { ...state.customBackground, opacity } }))
      }, opacity)
      await page.evaluate(() => document.activeElement?.blur()); await settle()
      const blurred = await paint(owner), box = await owner.boundingBox()
      assert.ok(blurred.alpha >= .775, '透明度拉满时输入区也保留至少 78% 底色')
      assert.equal((await paint(other)).alpha, 0, '只有一层承托底色')
      assert.notEqual(blurred.shadow, 'none', '失焦保留轻阴影')
      await input.focus(); await settle()
      const focused = await paint(owner)
      assert.notEqual(focused.border, blurred.border, '聚焦加深边界')
      assert.match(focused.shadow, /0px 0px 0px 1px/, '聚焦环可见')
      assert.deepEqual(await owner.boundingBox(), box, '聚焦不造成布局跳动')
    }
    await frame.locator('.composer-expand').click(); await settle()
    assert.ok((await paint(frame)).alpha >= .775, '展开态同样保留底色')
    assert.equal((await paint(surface)).alpha, 0, '展开态不重复铺底')
    await frame.locator('.composer-expand').click(); await settle()
    assert.equal(await input.inputValue(), '动态壁纸上的草稿')
    for (const expanded of [false, true]) {
      if (expanded) { await frame.locator('.composer-expand').click(); await settle() }
      for (const token of scene === 'home' ? ['/'] : ['/', '@']) {
        await input.fill(''); await input.focus(); await settle()
        const before = await surface.boundingBox()
        await input.fill(token)
        const menu = page.locator(token === '/' ? '.composer-skill-menu:not(.composer-mention-menu)' : '.composer-mention-menu')
        await menu.waitFor(); await settle()
        assert.equal(await menu.evaluate(el => getComputedStyle(el).position), 'absolute', '背景不能把候选浮层改成普通排版')
        assert.deepEqual(await surface.boundingBox(), before, '候选列表不能撑高或移动输入框')
        const box = await menu.boundingBox(), surfaceBox = await surface.boundingBox()
        assert.ok(box.x >= 0 && box.x + box.width <= width + 1 && box.y >= 0 && box.y + box.height <= 961, '候选列表不能越过视口')
        if (expanded) {
          const toolbarBox = await page.locator('.composer-toolbar').boundingBox()
          assert.ok(box.y >= surfaceBox.y && box.y + box.height <= toolbarBox.y, '展开后候选浮层留在面板内、工具栏上方')
        } else assert.ok(box.y + box.height <= surfaceBox.y || box.y >= surfaceBox.y + surfaceBox.height, '候选列表应浮在输入框外侧')
        const heading = menu.locator('.composer-skill-menu-heading')
        assert.equal(await heading.evaluate(el => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) }), true, '候选浮层不能被输入框裁切或被壁纸层遮住')
        await input.press('Escape'); await menu.waitFor({ state: 'hidden' })
        assert.equal(await input.inputValue(), token, '关闭候选保留草稿')
        assert.equal(await input.evaluate(el => el === document.activeElement), true, '关闭候选后仍能继续输入')
      }
    }
    await frame.locator('.composer-expand').click(); await settle()
    await input.fill('动态壁纸上的草稿')
    await page.evaluate(() => document.activeElement?.blur()); await settle()
    await page.screenshot({ path: join(output, 'wallpaper-' + theme + '-' + scene + '-' + width + '.png'), animations: 'disabled' })
  }
  assert.deepEqual(errors, [])
  console.log(`通过：双主题首页/会话/设计会话桌面与窄窗、整体浮雕/内部平整、发送/禁用/鼠标按下/焦点、权限/模型/侧栏菜单与多选、展开输入和任务切换、草稿保持及基础主题隔离。截图：${output}`)
} finally {
  await browser?.close()
  await server.close()
}
