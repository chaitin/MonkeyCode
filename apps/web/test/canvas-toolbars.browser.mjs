/**
 * [INPUT]: 真实画布组件、生产 CSS、本地隔离运行时、本机 Chromium 与 Python 标准库。
 * [OUTPUT]: 验证十语演示文稿菜单的焦点，解包实际下载的 PPTX 核对逐页图片。验证空格临时平移、V/H 工具与十语标签。验证跨语言合成模式与原始选区、已改名的合成与同名普通图片。验证裁剪、笔路径与消除笔迹跨语言的坐标和焦点，检查工具条外观与主工具交互，以及错误节点在平移、选择工具下的鼠标命中。
 * [POS]: node apps/web/test/canvas-toolbars.browser.mjs；截图保存到临时目录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFileSync } from 'node:child_process'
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
    for (const bar of [globalBar, contextualBar]) {
      await contained(bar)
      const surface = await styles(bar)
      assert.equal(surface.radius, '12px')
      assert.ok(surface.shadow !== 'none' && !surface.shadow.includes('inset'), '只有底板保留单层轻阴影')
      for (const button of await bar.locator('button:not(.design-help-panel button)').all()) assert.equal((await styles(button)).shadow, 'none', '工具条内部按钮不能再单独凸起')
    }
    await contained(navigation)
    assert.equal((await styles(navigation)).shadow, 'none', '右上角导航按钮共用透明外框')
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
  await page.setViewportSize({ width: 1200, height: 820 })
  await page.goto(new URL('/test/canvas-toolbar-preview.html?kind=image', server.resolvedUrls.local[0]).href)
  const imageBar = page.locator('.design-canvas-image-toolbar')
  await imageBar.waitFor()
  const changeLanguage = async language => {
    await page.evaluate(async language => {
      const source = performance.getEntriesByType('resource').find(entry => new URL(entry.name).pathname === '/src/shared/i18n/index.ts')
      await (await import(source.name)).setLocale(language)
    }, language)
    await page.waitForFunction(lang => document.documentElement.lang === lang, language)
  }
  const enterTool = async key => {
    await page.locator('.design-canvas-viewport').focus()
    await page.keyboard.press(key)
  }
  await enterTool('c')
  await imageBar.locator('.design-crop-ratio-trigger').click()
  await openMenu.getByRole('menuitemradio', { name: '16:9', exact: true }).click()
  const widthField = imageBar.locator('input[type="number"]').first()
  await widthField.fill('540')
  const cropBox = page.locator('.design-crop-selection')
  const originalCrop = await cropBox.getAttribute('style')
  const widthNames = new Set()
  const locales = ['zh-CN', 'en-US', 'zh-TW', 'ja-JP', 'ko-KR', 'es-419', 'fr-FR', 'de-DE', 'ru-RU', 'ar']
  for (const locale of locales) {
    await changeLanguage(locale)
    assert.equal(await widthField.evaluate(el => el === document.activeElement), true)
    assert.equal(await widthField.inputValue(), '540')
    assert.equal(await cropBox.getAttribute('style'), originalCrop)
    assert.equal(await imageBar.locator('.design-crop-ratio-trigger').innerText(), '16:9')
    widthNames.add(await widthField.getAttribute('aria-label'))
  }
  assert.equal(widthNames.size, 10)
  assert.equal(await page.locator('.handle-nw').getAttribute('aria-label'), 'مقبض الاقتصاص العلوي الأيسر')
  await enterTool('p')
  const imageNode = page.locator('.design-canvas-node.is-image')
  const bounds = await imageNode.boundingBox()
  const point = (x, y) => page.mouse.click(bounds.x + bounds.width * x, bounds.y + bounds.height * y)
  await point(.25, .35); await point(.5, .35); await point(.35, .6); await point(.25, .35)
  const outline = page.locator('.design-pen-path')
  const path = await outline.getAttribute('d')
  assert.match(path, /Z$/)
  const confirm = imageBar.locator('.design-crop-confirm')
  assert.equal(await confirm.isEnabled(), true)
  await changeLanguage('de-DE')
  assert.equal(await outline.getAttribute('d'), path)
  assert.equal(await confirm.isEnabled(), true)
  assert.match(await imageBar.locator('.design-pen-toolbar-status').innerText(), /3.*Geschlossen/)
  await enterTool('e')
  await page.mouse.move(bounds.x + bounds.width * .3, bounds.y + bounds.height * .5)
  await page.mouse.down()
  await page.mouse.move(bounds.x + bounds.width * .5, bounds.y + bounds.height * .6, { steps: 4 })
  await page.mouse.up()
  const brush = page.locator('.design-canvas-erase-draft polyline')
  const stroke = await brush.getAttribute('points')
  assert.ok(stroke.split(' ').length >= 2)
  await changeLanguage('ar')
  assert.equal(await brush.getAttribute('points'), stroke)
  assert.equal(await confirm.isEnabled(), true)
  await imageBar.getByRole('button', { name: 'مسح ضربات الفرشاة' }).click()
  assert.equal(await brush.count(), 0)
  assert.equal(await confirm.isEnabled(), false)
  assert.equal(await imageNode.count(), 1)
  await page.setViewportSize({ width: 480, height: 820 })
  await page.goto(new URL('/test/canvas-toolbar-preview.html?kind=image', server.resolvedUrls.local[0]).href)
  await imageBar.waitFor()
  for (const locale of locales) {
    await changeLanguage(locale)
    const barBounds = await contained(imageBar)
    for (const button of await imageBar.getByRole('button').all()) {
      const rect = await contained(button)
      assert.ok(rect.x >= barBounds.x - 1 && rect.x + rect.width <= barBounds.x + barBounds.width + 1, locale)
      assert.ok(rect.y >= barBounds.y - 1 && rect.y + rect.height <= barBounds.y + barBounds.height + 1, locale)
    }
  }

  for (const height of [360, 520]) {
    await page.setViewportSize({ width: 480, height })
    await page.goto(new URL('/test/canvas-toolbar-preview.html?kind=image', server.resolvedUrls.local[0]).href)
    await imageBar.waitFor()
    await changeLanguage('de-DE')
    await contained(imageBar)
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
  await page.goto(new URL('/test/canvas-toolbar-preview.html?kind=html&recoverAsset', server.resolvedUrls.local[0]).href)
  const retry = page.locator('.design-canvas-node-failure button')
  await retry.waitFor()
  await page.locator('.design-canvas-viewport').focus()
  await page.keyboard.press('h')
  await page.locator('.design-canvas-viewport.tool-hand').waitFor()
  const beforePan = await page.locator('.design-canvas-world').evaluate(el => el.style.transform)
  const box = await retry.boundingBox()
  assert.ok(box)
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 45, y + 20, { steps: 6 })
  await page.mouse.up()
  assert.notEqual(await page.locator('.design-canvas-world').evaluate(el => el.style.transform), beforePan)
  assert.ok(await retry.isVisible(), '平移经过重载按钮仍保留失败状态')
  await page.keyboard.press('v')
  await page.locator('.design-canvas-viewport.tool-select').waitFor()
  await retry.click()
  await page.locator('[data-canvas-node="preview-node"] iframe').waitFor()
  assert.equal(await retry.count(), 0, '选择工具下鼠标重载后恢复原作品')
  await page.setViewportSize({ width: 480, height: 660 })
  await page.goto(new URL('/test/canvas-toolbar-preview.html?compose', server.resolvedUrls.local[0]).href)
  const oldFailure = page.locator('[data-canvas-node="3a324726-5c22-4b70-ad7a-7c2a9a29806f"] [role="alert"]')
  const newFailure = page.locator('[data-canvas-node="renamed"] [role="alert"]')
  const ordinary = page.locator('[data-canvas-node="imported"] img[alt="合成海报"]')
  await oldFailure.waitFor({ state: 'attached' })
  await newFailure.waitFor({ state: 'attached' })
  await ordinary.waitFor({ state: 'attached' })
  await changeLanguage('ja-JP')
  const mode = page.locator('.design-global-compose-menu')
  const compose = page.locator('.design-global-compose')
  await mode.click()
  await openMenu.getByRole('menuitemradio', { name: /基準画像に合わせて合成/ }).click()
  const chosenMode = openMenu.getByRole('menuitemradio', { checked: true })
  await page.mouse.move(0, 0)
  await page.keyboard.press('End')
  assert.equal(await chosenMode.evaluate(el => el === document.activeElement), true)
  const labels = new Set()
  for (const language of locales) {
    await changeLanguage(language)
    await contained(openMenu)
    await contained(page.locator('.design-canvas-compose-hint'))
    assert.equal(await chosenMode.evaluate(el => el === document.activeElement), true)
    assert.match(await compose.innerText(), new RegExp(new Intl.NumberFormat(language).format(2)))
    assert.equal(await newFailure.innerText(), await oldFailure.innerText())
    assert.equal(await ordinary.count(), 1)
    labels.add(await chosenMode.innerText())
  }
  assert.equal(labels.size, locales.length)
  await mode.click()
  await openMenu.waitFor({ state: 'hidden' })
  await compose.click()
  await page.waitForFunction(() => document.documentElement.dataset.composition)
  assert.deepEqual(await page.evaluate(() => JSON.parse(document.documentElement.dataset.composition)), {
    nodeIds: ['preview-node', 'lettering'], primaryNodeId: 'lettering', compositeMode: 'align',
  })
  assert.equal(await page.locator('.design-canvas-compose-hint').count(), 0)
  await enterTool('v')
  const pointer = page.locator('.design-global-tool-picker')
  const visibleLabels = new Set()
  await page.keyboard.down('Space')
  try {
    for (const language of locales) {
      await changeLanguage(language)
      assert.equal(await pointer.getAttribute('aria-keyshortcuts'), 'H Space')
      visibleLabels.add(await pointer.innerText())
    }
  } finally {
    await page.keyboard.up('Space')
  }
  assert.equal(visibleLabels.size, locales.length)
  assert.equal(await pointer.getAttribute('aria-keyshortcuts'), 'V')
  await enterTool('h')
  await page.locator('.design-canvas-viewport.tool-hand').waitFor()
  assert.equal(await pointer.innerText(), 'تحريك')
  await enterTool('v')
  await page.locator('.design-canvas-viewport.tool-select').waitFor()
  assert.equal(await pointer.innerText(), 'تحديد')
  await page.setViewportSize({ width: 440, height: 660 })
  await page.goto(new URL('/test/canvas-toolbar-preview.html?kind=deck', server.resolvedUrls.local[0]).href)
  const downloadDeck = page.getByRole('button', { name: '下载', exact: true })
  await downloadDeck.click()
  await openMenu.waitFor()
  await page.keyboard.press('End')
  const imageItem = openMenu.getByRole('menuitem').last()
  const downloadLabels = new Set()
  for (const language of locales) {
    await changeLanguage(language)
    await contained(openMenu)
    for (const item of await openMenu.getByRole('menuitem').all()) await contained(item)
    const active = await imageItem.evaluate(el => el === document.activeElement)
    assert.ok(active, `切换至 ${language} 后应能直接按 Enter 导出图片版`)
    downloadLabels.add(await imageItem.innerText())
    const help = page.locator('.design-global-help-anchor')
    assert.equal(await help.evaluate(el => JSON.parse(getComputedStyle(el, '::before').content)), await help.locator('button').first().getAttribute('aria-label'))
  }
  assert.equal(downloadLabels.size, locales.length)
  const downloaded = page.waitForEvent('download')
  await page.keyboard.press('Enter')
  const deck = await downloaded
  assert.equal(deck.suggestedFilename(), '京都 — عرض.pptx')
  const file = join(output, deck.suggestedFilename())
  await deck.saveAs(file)
  execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', `
import posixpath, sys, zipfile
import xml.etree.ElementTree as ET
from hashlib import sha256
ns = {'p':'http://schemas.openxmlformats.org/presentationml/2006/main', 'a':'http://schemas.openxmlformats.org/drawingml/2006/main', 'r':'http://schemas.openxmlformats.org/officeDocument/2006/relationships'}
with zipfile.ZipFile(sys.argv[1]) as deck:
    assert len(ET.fromstring(deck.read('ppt/presentation.xml')).findall('.//p:sldId', ns)) == 2
    pictures = []
    for index in (1, 2):
        slide = ET.fromstring(deck.read(f'ppt/slides/slide{index}.xml'))
        assert len(slide.findall('.//p:pic', ns)) == 1 and not slide.findall('.//a:t', ns)
        embed = slide.find('.//p:pic//a:blip', ns).attrib['{' + ns['r'] + '}embed']
        rels = ET.fromstring(deck.read(f'ppt/slides/_rels/slide{index}.xml.rels'))
        target = next(rel.attrib['Target'] for rel in rels if rel.attrib['Id'] == embed)
        data = deck.read(posixpath.normpath(posixpath.join('ppt/slides', target)).lstrip('/'))
        assert len(data) > 1000
        pictures.append(sha256(data).digest())
    assert pictures[0] != pictures[1]
`, file])
  assert.deepEqual(errors, [], '真实画布不能出现运行时错误')
  console.log(`通过：十语 PPTX 图片版导出、窄屏图片工具、跨语言选区与笔迹、双主题桌面/窄栏、图片/HTML 工具条、单层底板、平按钮、悬停/选中/焦点、工具切换/小地图/缩放、菜单/危险操作和定位保持，基础主题不变。截图：${output}`)
} finally {
  await browser?.close()
  await server.close()
}
