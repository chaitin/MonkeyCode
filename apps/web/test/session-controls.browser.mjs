/**
 * [INPUT]: 真实首页、会话页和统一模型菜单，生产 CSS 与本机 Chromium。
 * [OUTPUT]: 验证四主题与窄窗中的分类、搜索聚焦无内框、独立选择、键盘操作、弹层边界与跨分类滚动重置。
 * [POS]: node apps/web/test/session-controls.browser.mjs；复用隔离预览，截图写临时目录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')
const root = fileURLToPath(new URL('..', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-model-categories-'))
const server = await createServer({ root, configFile: join(root, 'vite.config.ts'), cacheDir: join(output, 'vite-cache'), logLevel: 'error', server: { host: '127.0.0.1', port: 0 } })
let browser
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '需要本机 Chromium')
  browser = await chromium.launch({ executablePath, headless: true })
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/fonts/fonts.css', route => route.fulfill({ contentType: 'text/css', body: '' }))
  const menu = page.locator('.composer-model-menu[data-open]')
  const contained = async () => {
    const box = await menu.boundingBox(), viewport = page.viewportSize()
    assert.ok(box && box.x >= -1 && box.x + box.width <= viewport.width + 1 && box.y >= -1 && box.y + box.height <= viewport.height + 1, '菜单在视口内')
    assert.equal(await menu.evaluate(el => el.scrollWidth > el.clientWidth + 1), false, '菜单不横向溢出')
  }
  for (const [scene, width, height, theme] of [['home', 1440, 900, 'light'], ['home', 390, 700, 'dark'], ['session', 1180, 620, 'dark'], ['session', 390, 700, 'light'], ['home', 1440, 900, 'century-blue'], ['home', 390, 700, 'textured-gray']]) {
    await page.setViewportSize({ width, height })
    await page.goto(`${server.resolvedUrls.local[0]}test/session-controls-preview.html?scene=${scene}&idle&media-models&background&theme=${theme}`)
    await page.waitForFunction(value => ['light', 'dark'].includes(value)
      ? !document.documentElement.dataset.theme && document.documentElement.classList.contains('dark') === (value === 'dark')
      : document.documentElement.dataset.theme === value, theme)
    const trigger = page.locator('.composer-model')
    await trigger.waitFor()
    assert.equal(await page.locator('.media-model-trigger').count(), 0)
    await trigger.click()
    await menu.waitFor()
    assert.deepEqual(await menu.getByRole('tab').allTextContents(), ['对话', '图片', '视频'])
    assert.equal(await menu.getByRole('tab', { name: '对话', exact: true }).getAttribute('aria-selected'), 'true')
    await contained()
    await page.screenshot({ path: join(output, `${scene}-${theme}-${width}-chat.png`) })
    const field = menu.locator('.composer-model-search')
    const rest = await field.boundingBox()
    await field.locator('input').focus()
    assert.deepEqual(await field.boundingBox(), rest, '聚焦不改变搜索框尺寸或位置')
    assert.equal(rest.height, 28)
    const innerStyle = await field.locator('input').evaluate(el => {
      const style = getComputedStyle(el)
      return { border: style.borderWidth, shadow: style.boxShadow, background: style.backgroundColor, outline: style.outlineStyle }
    })
    assert.deepEqual(innerStyle, { border: '0px', shadow: 'none', background: 'rgba(0, 0, 0, 0)', outline: 'none' }, '输入只承担文字，焦点由整个外壳表示')
    await page.screenshot({ path: join(output, `${scene}-${theme}-${width}-search-focused.png`) })
    await menu.getByRole('tab', { name: '图片', exact: true }).click()
    assert.equal(await menu.locator('.composer-model-thinking').count(), 0)
    assert.equal(await menu.getByRole('menuitemradio', { checked: true }).textContent(), 'Agnes Image')
    const search = menu.locator('input')
    await search.fill('Flux')
    assert.equal(await menu.getByRole('menuitemradio').count(), 1)
    await search.press('ArrowDown')
    assert.equal(await menu.getByRole('menuitemradio').evaluate(el => el === document.activeElement), true)
    await page.keyboard.press('Enter')
    await menu.waitFor({ state: 'hidden' })
    await page.waitForFunction(el => el === document.activeElement, await trigger.elementHandle())
    assert.match(await trigger.getAttribute('title'), /Flux 2/)
    assert.equal(await trigger.locator('.composer-model-name').textContent(), 'grok-4.7')
    await trigger.click()
    await menu.getByRole('tab', { name: '图片', exact: true }).click()
    assert.equal(await menu.getByRole('menuitemradio', { checked: true }).textContent(), 'Flux 2')
    await contained()
    await page.screenshot({ path: join(output, `${scene}-${theme}-${width}-image.png`) })
    await menu.getByRole('tab', { name: '图片', exact: true }).focus()
    await page.keyboard.press('ArrowRight')
    assert.equal(await menu.getByRole('tab', { name: '视频', exact: true }).getAttribute('aria-selected'), 'true')
    assert.equal(await menu.getByRole('menuitemradio', { checked: true }).textContent(), 'Agnes Video')
    await menu.getByRole('menuitemradio', { name: /^Veo 3.1/ }).click()
    await menu.waitFor({ state: 'hidden' })
    assert.match(await trigger.getAttribute('title'), /Flux 2.*Veo 3.1/)
    await trigger.click()
    await menu.getByRole('tab', { name: '对话', exact: true }).click()
    await menu.locator('.composer-model-thinking').click()
    await page.locator('.composer-thinking-menu[data-open]').waitFor()
    await page.keyboard.press('Escape')
    await page.locator('.composer-thinking-menu[data-open]').waitFor({ state: 'hidden' })
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'hidden' })
    await page.waitForFunction(el => el === document.activeElement, await trigger.elementHandle())
  }
  // -- 长列表：每类都可滚动，避免短列表自动归零掩盖跨分类位置串用。 --
  await page.evaluate(async () => {
    const { useSettings } = await import('/src/features/settings/store.ts')
    const config = useSettings.getState().config
    const templates = [config.models.all.find(model => model.id === 'grok'), ...['image', 'video'].map(kind => config.models.all.find(model => model.kind === kind))]
    const extra = templates.flatMap(model => Array.from({ length: 20 }, (_, index) => ({ ...model, id: `${model.id}-long-${index}`, display_name: `ZZ ${model.display_name} ${index}` })))
    useSettings.setState({ config: { ...config, models: { ...config.models, all: [...config.models.all, ...extra] } } })
  })
  for (const width of [1180, 390]) {
    await page.setViewportSize({ width, height: 700 })
    await page.locator('.composer-model').click()
    const list = menu.locator('.composer-model-list')
    let bounds
    for (const name of ['对话', '图片', '视频', '对话']) {
      await menu.getByRole('tab', { name, exact: true }).click()
      assert.equal(await list.evaluate(el => el.scrollTop), 0, `${width}px：切换到${name}从顶部展示`)
      bounds ??= await menu.boundingBox()
      assert.deepEqual(await menu.boundingBox(), bounds, '切换分类不改变弹层尺寸或位置')
      assert.ok(await list.evaluate(el => { el.scrollTop = el.scrollHeight; return el.scrollTop > 0 }), `${name}列表必须足够长以覆盖滚动场景`)
    }
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'hidden' })
  }
  assert.deepEqual(errors, [])
  console.log(`模型分类浏览器验收通过；截图：${output}`)
} finally {
  await browser?.close()
  await server.close()
}
