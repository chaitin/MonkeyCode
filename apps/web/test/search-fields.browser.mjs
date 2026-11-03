/**
 * [INPUT]: 搜索框的实际 DOM 结构、生产 CSS 与本机 Chromium，不连接账号或调用模型。
 * [OUTPUT]: 验证通用搜索外观、模型/设计资源/能力菜单的紧凑搜索一致、内层聚焦后不重复绘制，以及四主题壁纸搜索与列表共底。
 * [POS]: node apps/web/test/search-fields.browser.mjs；截图写临时目录。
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
const output = mkdtempSync(join(tmpdir(), 'monkeyai-search-fields-'))
const css = readFileSync(join(web, 'src/app/emboss.css'), 'utf8')
const start = css.indexOf('/* 两种浮雕主题的搜索框共用地址栏')
const end = css.indexOf('/* 搜索框统一外观结束。 */', start)
assert.ok(start >= 0 && end > start)
const previousCss = css.slice(0, start) + css.slice(end)
const input = (attrs = '') => `<input ${attrs} value="搜索测试" aria-label="搜索测试">`
const sharedInput = attrs => input(`data-slot="input" class="h-8 w-full border border-input px-3 shadow-xs focus-visible:ring-3" ${attrs}`)
const icon = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" style="flex-shrink:0" aria-hidden="true"><circle cx="7" cy="7" r="4"/><path d="m10 10 4 4"/></svg>'
const rows = [
  ['积分、分享、标签、模型列表', sharedInput('type="search"')],
  ['资源库和技能库', `<div data-search-field data-slot="input-group" class="flex h-9 items-center border border-input shadow-xs"><div data-slot="input-group-addon" class="pl-2">${icon}</div>${input('data-slot="input-group-control" class="min-w-0 flex-1 border-0 bg-transparent px-3 shadow-none"')}</div>`],
  ['模型菜单', `<div class="capability-search composer-model-search">${sharedInput('')}</div>`],
  ['专家、技能和连接器菜单', `<div class="capability-search">${sharedInput('')}</div>`],
  ['全局搜索', `<div class="search-dialog-field">${icon}${input()}</div>`],
  ['设计资源', `<div class="design-resource-panel" style="position:static;width:100%"><div class="capability-search">${sharedInput('')}</div></div>`],
  ['画布素材', `<label class="design-canvas-asset-search">${input()}</label>`],
  ['媒体素材、效果和转场', `<label class="media-project-source-search">${icon}${input()}</label>`],
  ['浏览器首页', `<form class="design-browser-start-search">${input()}</form>`],
]
const fieldSelectors = ['input', '[data-search-field]', '.composer-model-search', '.capability-search', '.search-dialog-field', '.capability-search', '.design-canvas-asset-search input', '.media-project-source-search', '.design-browser-start-search']
const styles = ['app/styles.css', 'shared/ui/composer.css', 'shared/ui/picker-search-input.css', 'widgets/session-controls/session-controls.css', 'features/workspace/workspace.css', 'features/sessions/design-resource-picker.css', 'features/design-canvas/design-canvas.css', 'app/shell/search-dialog.css', 'shared/theme/background.css']
const html = `<html><head><meta charset="utf-8">${styles.map(path => `<link rel="stylesheet" href="/src/${path}?direct">`).join('')}</head><body><main style="padding:24px;max-width:640px;margin:auto">${rows.map(([label, markup], i) => `<section data-case="${i}" style="margin:16px 0"><p>${label}</p>${markup}</section>`).join('')}<div data-address-reference>${input('data-slot="input" class="design-browser-address" style="position:static;width:100%"')}</div><div data-unchanged>${sharedInput('type="text"')}<textarea data-slot="textarea">普通多行输入</textarea><button data-slot="select-trigger" class="billing-filter-select">积分下拉</button></div></main></body></html>`
const server = await createServer({ root: web, configFile: join(web, 'vite.config.ts'), cacheDir: join(output, 'vite-cache'), logLevel: 'error', server: { host: '127.0.0.1', port: 0 } })
let browser
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '没有可用的本机 Chromium')
  browser = await chromium.launch({ executablePath, headless: true })
  const page = await browser.newPage({ viewport: { width: 820, height: 1200 } })
  await page.route('**/test/search-fields-fixture.html', route => route.fulfill({ contentType: 'text/html', body: html }))
  await page.route('**/fonts/fonts.css', route => route.fulfill({ contentType: 'text/css', body: '' }))
  await page.goto(new URL('/test/search-fields-fixture.html', server.resolvedUrls.local[0]).href)
  const theme = value => page.evaluate(value => { document.documentElement.dataset.theme = value; document.documentElement.classList.toggle('dark', value === 'dark' || value === 'textured-gray') }, value)
  const setCss = value => page.evaluate(value => { let style = document.querySelector('#emboss-under-test'); if (!style) { style = document.createElement('style'); style.id = 'emboss-under-test'; document.head.append(style) } style.textContent = value }, value)
  const metrics = locator => locator.evaluate(el => { const style = getComputedStyle(el); return { background: style.backgroundColor, shadow: style.boxShadow, radius: style.borderRadius, padding: style.paddingInline, outline: style.outlineStyle, outlineWidth: style.outlineWidth } })
  for (const width of [820, 360]) for (const value of ['light', 'dark', 'century-blue', 'textured-gray']) {
    await page.setViewportSize({ width, height: 1200 })
    await page.locator('[data-case="0"] input').evaluate(el => { el.removeAttribute('data-search-field'); el.setAttribute('type', 'search') })
    await theme(value)
    await setCss(previousCss)
    const before = await Promise.all((await page.locator('input,textarea,button,[data-search-field],.composer-model-search,.capability-search,.search-dialog-field,.media-project-source-search,.design-browser-start-search').all()).map(metrics))
    const unchangedBefore = await Promise.all((await page.locator('[data-unchanged] > *').all()).map(metrics))
    await setCss(css)
    if (value === 'light' || value === 'dark') {
      const after = await Promise.all((await page.locator('input,textarea,button,[data-search-field],.composer-model-search,.capability-search,.search-dialog-field,.media-project-source-search,.design-browser-start-search').all()).map(metrics))
      assert.deepEqual(after, before, `${value} 不应受影响`)
      continue
    }
    assert.deepEqual(await Promise.all((await page.locator('[data-unchanged] > *').all()).map(metrics)), unchangedBefore, '普通输入、多行输入和积分下拉不应改变')
    const address = await metrics(page.locator('[data-address-reference] input'))
    let reference
    for (let i = 0; i < rows.length; i++) {
      const row = page.locator(`[data-case="${i}"]`)
      const field = row.locator(fieldSelectors[i])
      const normal = await metrics(field)
      const visual = { background: normal.background, shadow: normal.shadow, radius: normal.radius }
      if (i === 5) {
        assert.equal(normal.radius, '8px', '设计资源复用菜单的紧凑圆角')
        assert.equal(normal.shadow, 'none', '菜单搜索保持平面')
      } else {
        reference ??= visual
        assert.deepEqual(visual, reference, `${value} ${width}px ${rows[i][0]} 外观应一致`)
        assert.equal(normal.background, address.background, '搜索底色应与参考地址栏一致')
        assert.equal(normal.shadow, address.shadow, '搜索内阴影应与参考地址栏一致')
        assert.equal(normal.radius, '999px')
        assert.ok(normal.shadow.includes('inset'), '搜索槽应为内凹')
      }
      const bounds = await field.boundingBox()
      assert.ok(bounds && bounds.height >= 24 && bounds.height <= 56, `${rows[i][0]} 应保留正常的搜索框高度`)
      const control = row.locator('input')
      if (fieldSelectors[i] !== 'input' && !fieldSelectors[i].endsWith(' input')) {
        const inner = await metrics(control)
        assert.equal(inner.shadow, 'none', '组合搜索框不能叠第二层阴影')
        assert.equal(inner.background, 'rgba(0, 0, 0, 0)')
      }
      await control.focus()
      assert.equal(await control.evaluate(el => el.matches(':focus-visible')), true)
      const focused = await metrics(field)
      assert.equal(focused.shadow, normal.shadow, '聚焦不能改变凹槽阴影')
      assert.equal(focused.outlineWidth, '2px', '键盘焦点必须可见')
      if (fieldSelectors[i] !== 'input' && !fieldSelectors[i].endsWith(' input')) {
        const innerFocused = await metrics(control)
        assert.equal(innerFocused.shadow, 'none', `${value} ${rows[i][0]} 聚焦后不能重新叠加内层阴影`)
        assert.equal(innerFocused.background, 'rgba(0, 0, 0, 0)')
        assert.equal(innerFocused.outline, 'none', `${value} ${rows[i][0]} 组合搜索的焦点提示只画在外层`)
      }
      await control.fill('筛选内容')
      assert.equal(await control.inputValue(), '筛选内容')
      await control.blur()
      if (i === 0) {
        await control.evaluate(el => { el.removeAttribute('type'); el.setAttribute('data-search-field', '') })
        assert.deepEqual(await metrics(field), normal, '标签及模型列表的搜索标记应与原生搜索框外观一致')
      }
    }
    await page.screenshot({ path: join(output, `${value}-${width}-search-fields.png`), fullPage: true })
  }
  for (const index of [2, 3]) await page.locator(`[data-case="${index}"] .capability-search`).evaluate(field => {
    const menu = document.createElement('div')
    menu.className = 'composer-menu capability-submenu'
    menu.dataset.slot = 'dropdown-menu-sub-content'
    field.replaceWith(menu)
    menu.append(field)
  })
  const menuSearch = page.locator('[data-case="3"] .capability-search')
  const modelSearch = page.locator('[data-case="2"] .capability-search')
  const designSearch = page.locator('[data-case="5"] .capability-search')
  for (const value of ['light', 'dark', 'century-blue', 'textured-gray']) {
    await theme(value)
    const plain = await metrics(menuSearch)
    assert.deepEqual(await metrics(designSearch), plain, `${value}：设计资源与能力菜单搜索外观一致`)
    assert.deepEqual(await metrics(modelSearch), plain, `${value}：模型与能力菜单搜索外观一致`)
    for (const field of [menuSearch, designSearch, modelSearch]) assert.equal((await field.boundingBox()).height, 28)
    await page.evaluate(() => document.documentElement.setAttribute('data-custom-background', ''))
    for (const field of [menuSearch, designSearch, modelSearch]) for (const focused of [false, true]) {
      if (focused) await field.locator('input').focus()
      const outer = await metrics(field)
      const inner = await metrics(field.locator('input'))
      assert.equal(outer.background, 'rgba(0, 0, 0, 0)', `${value}：壁纸菜单搜索与列表共底`)
      assert.equal(outer.shadow, 'none', `${value}：不另叠搜索槽阴影`)
      assert.equal(inner.background, 'rgba(0, 0, 0, 0)', `${value}：输入层不另铺底`)
      assert.equal(inner.shadow, 'none', `${value}：输入层不叠阴影`)
      assert.equal(await field.evaluate(el => getComputedStyle(el).borderTopWidth), '1px', `${value}：保留搜索边框`)
    }
    for (const field of [menuSearch, designSearch, modelSearch]) {
      await field.locator('input').fill('筛选内容')
      assert.equal(await field.locator('input').inputValue(), '筛选内容')
      await field.locator('input').blur()
    }
    await page.screenshot({ path: join(output, `${value}-wallpaper-menu-search.png`), fullPage: true })
    await page.evaluate(() => document.documentElement.removeAttribute('data-custom-background'))
    assert.deepEqual(await metrics(menuSearch), plain, `${value}：关闭壁纸恢复原主题外观`)
    assert.deepEqual(await metrics(designSearch), plain, `${value}：设计资源搜索恢复同一外观`)
    assert.deepEqual(await metrics(modelSearch), plain, `${value}：模型搜索恢复同一外观`)
  }
  console.log('通过：四主题的壁纸菜单搜索与列表共底，聚焦和输入正常，关闭壁纸恢复原外观。')
  console.log(`通过：通用搜索保留主题外观，设计资源与能力菜单在四主题下共用 28px 紧凑搜索框，桌面与窄栏聚焦无双层阴影，输入正常。截图：${output}`)
} finally {
  await browser?.close()
  await server.close()
}
