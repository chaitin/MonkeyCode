/**
 * [INPUT]: 真实公共浮层、对话大纲、ThemeBackground、隔离壁纸与本机 Chromium。
 * [OUTPUT]: 验证四主题静/动态壁纸下浮层底色、装饰浓度与滑杆；覆盖弹窗右上角关闭、输入、焦点、滚动、窄窗与关闭壁纸后的恢复。
 * [POS]: node apps/web/test/wallpaper-popups.browser.mjs；截图写临时目录，不连接真实账号，不代替 Win7 真机。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { chromium } from 'playwright'
import sharp from 'sharp'

const web = fileURLToPath(new URL('..', import.meta.url))
const components = '/@fs' + fileURLToPath(new URL('../../../packages/ui/src/components/', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-wallpaper-popups-'))
const image = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="900"><defs><linearGradient id="g" x2="100%" y2="100%"><stop stop-color="#688caf"/><stop offset=".5" stop-color="#d7b7cc"/><stop offset="1" stop-color="#99b4ad"/></linearGradient></defs><rect width="1280" height="900" fill="url(#g)"/><circle cx="800" cy="450" r="240" fill="#456a9b"/></svg>')).png().toBuffer()
const pixels = Buffer.alloc(64 * 128 * 3)
for (let y = 0; y < 128; y++) for (let x = 0; x < 64; x++) pixels.set(y < 64 ? [105, 145, 190] : [200, 150, 175], (y * 64 + x) * 3)
const gif = await sharp(pixels, { raw: { width: 64, height: 128, channels: 3, pageHeight: 64 } }).gif({ loop: 0, delay: [160, 160] }).toBuffer()
assert.equal((await sharp(gif, { animated: true }).metadata()).pages, 2)
const server = await createServer({ root: web, configFile: join(web, 'vite.config.ts'), cacheDir: join(output, 'vite-cache'), logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false } })
const errors = []
let browser
const slot = name => '[data-slot="' + name + '"]'
const lightTheme = theme => ['light', 'century-blue'].includes(theme)

async function mount(page, theme) {
  const modules = await page.evaluate(() => {
    const urls = performance.getEntriesByType('resource').map(entry => entry.name)
    return { react: urls.find(url => /\/react\.js(?:\?|$)/.test(url)), dom: urls.find(url => /\/react-dom_client\.js(?:\?|$)/.test(url)) }
  })
  assert.ok(modules.react && modules.dom, '沿用页面的 React，避免多实例')
  await page.evaluate(async ({ modules, components, theme }) => {
    const [react, dom, { ThemeBackground }, select, tooltip] = await Promise.all([
      import(modules.react), import(modules.dom), import('/src/shared/theme/ThemeBackground.tsx'),
      import(components + 'select.tsx'), import(components + 'tooltip.tsx'),
    ])
    document.documentElement.classList.toggle('dark', theme === 'dark' || theme === 'textured-gray')
    if (theme === 'light' || theme === 'dark') delete document.documentElement.dataset.theme
    else document.documentElement.dataset.theme = theme
    const h = (react.default ?? react).createElement
    const host = document.createElement('div')
    document.getElementById('root').append(host)
    ;(dom.default ?? dom).createRoot(host).render(h((react.default ?? react).Fragment, null,
      h(ThemeBackground),
      h('aside', { style: { position: 'fixed', right: 24, bottom: 24, zIndex: 40, display: 'flex', gap: 12 } },
        h(select.Select, { defaultValue: 'one', items: [{ value: 'one', label: '选项一' }, { value: 'two', label: '选项二' }] },
          h(select.SelectTrigger, { id: 'popup-select' }, h(select.SelectValue)),
          h(select.SelectContent, null, h(select.SelectItem, { value: 'one' }, '选项一'), h(select.SelectItem, { value: 'two' }, '选项二'))),
        h(tooltip.TooltipProvider, null, h(tooltip.Tooltip, null,
          h(tooltip.TooltipTrigger, { id: 'popup-tooltip' }, '查看提示'),
          h(tooltip.TooltipContent, null, '清晰的短提示'))))))
  }, { modules, components, theme })
  await page.locator('#popup-select').waitFor()
}

async function background(page, kind) {
  await page.evaluate(async ({ kind, image, gif }) => {
    const { usePrefs } = await import('/src/shared/prefs/store.ts')
    let source = image
    if (kind === 'motion') {
      const { saveWallpaper } = await import('/src/shared/theme/wallpaper-store.ts')
      source = await saveWallpaper('image', new Blob([new Uint8Array(gif)], { type: 'image/gif' }))
    }
    usePrefs.setState({ customBackground: { image: source, opacity: 25, blur: 3 }, backgroundPreview: undefined })
  }, { kind, image: 'data:image/png;base64,' + image.toString('base64'), gif: [...gif] })
  await page.waitForFunction(motion => document.documentElement.hasAttribute('data-custom-background') && document.documentElement.hasAttribute('data-animated-background') === motion && document.querySelector('.theme-background img')?.naturalWidth > 0, kind === 'motion')
}

async function opacity(page, value) {
  await page.evaluate(async value => {
    const { usePrefs } = await import('/src/shared/prefs/store.ts')
    usePrefs.setState({ customBackground: { ...usePrefs.getState().customBackground, opacity: value * 100 } })
  }, value)
  await page.waitForFunction(value => document.documentElement.style.getPropertyValue('--theme-background-opacity') === String(value), value)
}

async function paint(locator, kind) {
  await locator.waitFor()
  await locator.evaluate(node => Promise.all(node.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => {}))))
  if (kind === 'motion') {
    const canvas = locator.locator(':scope > canvas.theme-background-popup')
    await canvas.waitFor({ state: 'attached' })
    await locator.page().waitForFunction(node => node.width > 0 && node.getContext('2d').getImageData(0, 0, 1, 1).data[3] > 0, await canvas.elementHandle())
  }
  return locator.evaluate((node, kind) => {
    const css = getComputedStyle(node)
    const decoration = kind === 'motion' ? getComputedStyle(node.querySelector(':scope > canvas.theme-background-popup')) : getComputedStyle(node, '::before')
    const probe = document.createElement('span')
    probe.style.backgroundColor = 'var(--popover)'
    node.append(probe)
    const paper = getComputedStyle(probe).backgroundColor
    probe.remove()
    return { background: css.backgroundColor, opacity: Number(css.opacity), decoration: Number(decoration.opacity), paper, position: css.position }
  }, kind)
}

async function checkPopup(page, locator, theme, kind, name) {
  const levels = []
  for (const level of [0, .25, 1]) {
    await opacity(page, level)
    const css = await paint(locator, kind)
    assert.equal(css.opacity, 1, name + '：文字和整体不跟着变透明')
    if (lightTheme(theme)) {
      assert.equal(css.background, css.paper, name + '：使用弹层纸色，不再用侧栏灰')
      assert.ok(css.decoration <= .25, name + '：拉满仍以清晰浅底为主')
      if (level === .25) assert.ok(css.decoration > 0 && css.decoration <= .08, name + '：默认只保留很淡的壁纸')
    } else assert.equal(css.decoration, level, name + '：深色装饰浓度不变')
    levels.push(css.decoration)
  }
  assert.equal(levels[0], 0, name + '：滑杆归零时不画纹理')
  assert.ok(levels[0] < levels[1] && levels[1] < levels[2], name + '：装饰仍随滑杆变化')
  const box = await locator.boundingBox()
  assert.ok(box.x >= -1 && box.x + box.width <= page.viewportSize().width + 1, name + '：不横向越界')
  await opacity(page, .25)
  return paint(locator, kind)
}

async function close(page, name) {
  await page.keyboard.press('Escape')
  await page.locator(slot(name)).waitFor({ state: 'detached' })
}

async function plainStyle(locator) {
  await locator.waitFor()
  await locator.evaluate(node => Promise.all(node.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => {}))))
  return locator.evaluate(node => ({ background: getComputedStyle(node).backgroundColor, color: getComputedStyle(node).color, before: getComputedStyle(node, '::before').content }))
}

try {
  await server.listen()
  const origin = new URL(server.resolvedUrls.local[0]).origin
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '需要本机 Chromium')
  browser = await chromium.launch({ executablePath, headless: true })
  console.log('浮层验收目录：' + output)
  for (const theme of ['light', 'century-blue', 'dark', 'textured-gray']) for (const kind of ['static', 'motion']) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: kind === 'motion' ? 'no-preference' : 'reduce' })
    const page = await context.newPage()
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/*', route => /^https?:/.test(route.request().url()) && new URL(route.request().url()).origin !== origin ? route.abort() : route.continue())
    await page.goto(origin + '/test/popup-motion-preview.html')
    await mount(page, theme)
    await page.getByRole('button', { name: '打开菜单', exact: true }).click()
    const plainMenu = await plainStyle(page.locator(slot('dropdown-menu-content')))
    await close(page, 'dropdown-menu-content')
    await page.getByText('右键区域', { exact: true }).click({ button: 'right' })
    const plainContext = await plainStyle(page.locator(slot('context-menu-content')))
    await close(page, 'context-menu-content')
    await page.locator('#popup-tooltip').hover()
    const plainTooltip = await plainStyle(page.locator(slot('tooltip-content')))
    await page.mouse.move(1, 1)
    await page.locator(slot('tooltip-content')).waitFor({ state: 'detached' })
    await background(page, kind)
    await page.getByRole('button', { name: '打开菜单', exact: true }).click()
    const menu = page.locator(slot('dropdown-menu-content'))
    await checkPopup(page, menu, theme, kind, '菜单')
    await page.getByRole('menuitem', { name: '更多选项', exact: true }).hover()
    await checkPopup(page, page.locator(slot('dropdown-menu-sub-content')), theme, kind, '子菜单')
    await page.screenshot({ path: join(output, theme + '-' + kind + '-menus.png'), animations: 'disabled' })
    await close(page, 'dropdown-menu-sub-content')
    if (kind === 'static' && lightTheme(theme)) {
      await opacity(page, 1)
      const previous = await page.locator('main').getAttribute('style')
      const crop = async color => {
        await page.locator('main').evaluate((node, color) => { node.style.backgroundColor = color }, color)
        const buffer = await menu.screenshot({ animations: 'disabled' })
        const { width, height } = await sharp(buffer).metadata()
        return sharp(buffer).extract({ left: 12, top: 12, width: width - 24, height: height - 24 }).raw().toBuffer()
      }
      assert.ok((await crop('rgb(255,0,0)')).equals(await crop('rgb(0,0,255)')), '浅色菜单不透出后方内容')
      await page.locator('main').evaluate((node, previous) => previous === null ? node.removeAttribute('style') : node.setAttribute('style', previous), previous)
    }
    await close(page, 'dropdown-menu-content')
    for (const [label, name] of [['打开弹窗', 'dialog-content'], ['打开确认框', 'alert-dialog-content'], ['打开浮层', 'popover-content']]) {
      await page.getByRole('button', { name: label, exact: true }).click()
      const popup = page.locator(slot(name))
      await checkPopup(page, popup, theme, kind, label)
      if (name === 'dialog-content') {
        await page.getByRole('textbox', { name: '测试输入' }).fill('浮层保持清晰，也能正常输入')
        assert.equal(await page.getByRole('textbox', { name: '测试输入' }).inputValue(), '浮层保持清晰，也能正常输入')
        await page.locator('[data-scroll-body]').evaluate(node => { node.scrollTop = 70 })
        assert.ok(await page.locator('[data-scroll-body]').evaluate(node => node.scrollTop) > 0)
        await page.screenshot({ path: join(output, theme + '-' + kind + '-dialog.png'), animations: 'disabled' })
        const closeButton = popup.getByRole('button', { name: '关闭弹窗', exact: true })
        const dialogBox = await popup.boundingBox()
        const buttonBox = await closeButton.boundingBox()
        const top = buttonBox.y - dialogBox.y
        const right = dialogBox.x + dialogBox.width - buttonBox.x - buttonBox.width
        assert.ok(top >= 0 && top <= 24 && right >= 0 && right <= 24, `关闭按钮应在右上角，实际距顶部 ${top}px、右边 ${right}px`)
        await closeButton.click()
        await popup.waitFor({ state: 'detached' })
      } else if (name === 'alert-dialog-content') {
        await page.getByRole('button', { name: '取消', exact: true }).click()
        await popup.waitFor({ state: 'detached' })
      } else await close(page, name)
    }
    await page.locator('#popup-select').click()
    await checkPopup(page, page.locator(slot('select-content')), theme, kind, '选择列表')
    await page.getByRole('option', { name: '选项二', exact: true }).click()
    await page.locator(slot('select-content')).waitFor({ state: 'hidden' })
    assert.ok((await page.locator('#popup-select').textContent()).includes('选项二'))
    await page.getByText('右键区域', { exact: true }).click({ button: 'right' })
    assert.deepEqual(await plainStyle(page.locator(slot('context-menu-content'))), plainContext, '右键菜单保留原有清晰实底')
    await close(page, 'context-menu-content')
    await page.locator('#popup-tooltip').hover()
    assert.deepEqual(await plainStyle(page.locator(slot('tooltip-content'))), plainTooltip, '短提示保持高对比反色底')
    await page.mouse.move(1, 1)
    await page.evaluate(async () => { const { usePrefs } = await import('/src/shared/prefs/store.ts'); usePrefs.setState({ customBackground: null }) })
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-custom-background'))
    await page.getByRole('button', { name: '打开菜单', exact: true }).click()
    assert.deepEqual(await plainStyle(menu), plainMenu, '关闭壁纸后恢复原主题')
    assert.equal(await page.locator('canvas.theme-background-popup').count(), 0, '动态浮层画布清理')
    await close(page, 'dropdown-menu-content')

    await page.goto(origin + '/test/conversation-outline-preview.html')
    await page.locator('.conversation-outline-dot').first().waitFor()
    await mount(page, theme)
    await background(page, kind)
    await page.locator('.conversation-outline-dot').first().hover()
    const outline = page.locator('.conversation-outline-panel')
    await checkPopup(page, outline, theme, kind, '对话大纲')
    assert.equal(await outline.evaluate(node => getComputedStyle(node).position), 'absolute', '大纲不改定位')
    await page.screenshot({ path: join(output, theme + '-' + kind + '-outline.png'), animations: 'disabled' })
    const scroll = page.locator('.conversation-outline-body')
    await scroll.hover()
    await page.mouse.wheel(0, 160)
    await page.waitForFunction(() => document.querySelector('.conversation-outline-body').scrollTop > 0)
    await page.mouse.move(1, 1)
    await outline.waitFor({ state: 'hidden' })
    await page.setViewportSize({ width: 390, height: 700 })
    await page.locator('.conversation-outline-dot').first().hover()
    await checkPopup(page, outline, theme, kind, '窄窗大纲')
    await context.close()
    console.log('通过浮层：' + theme + ' / ' + kind)
  }
  assert.deepEqual(errors, [], '无页面运行错误')
} finally {
  await browser?.close()
  await server.close()
}
