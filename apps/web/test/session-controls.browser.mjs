/**
 * [INPUT]: 真实首页、会话页和统一模型菜单，生产 CSS 与本机 Chromium。
 * [OUTPUT]: 验证四主题与窄窗中的分类、搜索聚焦无内框、独立选择、键盘操作、弹层边界与跨分类滚动重置；命名主题不压缩菜单高度或抹掉深度选中底色；深度与模型高亮互不串用，保存深度期间列表节点、明度和弹层位置稳定且仍禁用；帧采样验证选中底板滑动和落点，同一模型刷新档位后重新对齐；真实滚轮可滚到底，矮窗中底部设置不重叠且可达。
 * [POS]: node apps/web/test/session-controls.browser.mjs。复用隔离预览，验证七档单行、窄窗与长译文子菜单，以及布局切换时的键盘焦点。截图写临时目录。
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
    const panel = menu.getByRole('tabpanel')
    assert.equal(await menu.getByRole('tab', { selected: true }).getAttribute('aria-controls'), await panel.getAttribute('id'))
    assert.equal(await panel.getAttribute('aria-labelledby'), await menu.getByRole('tab', { selected: true }).getAttribute('id'))
    await contained()
    const geometry = await menu.evaluate(el => ({ height: el.getBoundingClientRect().height, available: parseFloat(getComputedStyle(el).getPropertyValue('--available-height')), innerHeight: el.clientHeight, scrollHeight: el.scrollHeight }))
    assert.ok(Math.abs(geometry.height - Math.min(560, geometry.available)) <= 1, `${theme}：模型菜单按可用高度展开，不套普通菜单的 320px 上限；${JSON.stringify(geometry)}`)
    if (geometry.height >= 440) assert.ok(geometry.scrollHeight <= geometry.innerHeight + 1, `${theme}：空间足够时只滚动模型列表，不出现外层滚动条`)
    const selectionColors = await menu.locator('.composer-thinking-options').evaluate(el => ({
      group: getComputedStyle(el).backgroundColor,
      selected: getComputedStyle(el.querySelector('.composer-thinking-indicator')).backgroundColor,
      unselected: getComputedStyle(el.querySelector('[aria-checked="false"]')).backgroundColor,
    }))
    assert.notEqual(selectionColors.selected, 'rgba(0, 0, 0, 0)', `${theme}：深度选中底色不能透明`)
    assert.notEqual(selectionColors.selected, selectionColors.group, `${theme}：深度选中态必须与分段底板区分`)
    assert.notEqual(selectionColors.selected, selectionColors.unselected, `${theme}：选中与未选中深度不能只有字重不同`)
    if (scene === 'home' && theme === 'light') {
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      const motion = await depthMotion(page)
      assert.ok(motion.positions > 2, '选中底板经过中间位置，不能直接跳到目标档位')
      assert.ok(Math.abs(motion.finalLeft - motion.targetLeft) <= 1, '滑动结束后底板与选中按钮对齐')
      assert.ok(Math.abs(motion.finalWidth - motion.targetWidth) <= 1, '底板宽度适配选中按钮')
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await checkThinkingCatalogRefresh(page)
    }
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
    await field.locator('input').press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    assert.equal(await menu.locator('.composer-menu-model-row').nth(1).evaluate(el => el === document.activeElement), true, '方向键在模型列表按顺序移动')
    assert.equal(await menu.locator('.composer-thinking-option[data-highlighted]').count(), 0, '浏览模型不高亮深度按钮')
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
    assert.equal(await panel.getAttribute('aria-labelledby'), await menu.getByRole('tab', { selected: true }).getAttribute('id'))
    assert.equal(await menu.getByRole('menuitemradio', { checked: true }).textContent(), 'Agnes Video')
    await menu.getByRole('menuitemradio', { name: /^Veo 3.1/ }).click()
    await menu.waitFor({ state: 'hidden' })
    assert.match(await trigger.getAttribute('title'), /Flux 2.*Veo 3.1/)
    await trigger.click()
    const tabs = await menu.getByRole('tab', { name: '对话', exact: true }).boundingBox()
    await menu.getByRole('tab', { name: '对话', exact: true }).click()
    assert.deepEqual(await menu.getByRole('tab', { name: '对话', exact: true }).boundingBox(), tabs, '切换分类时页签不跳')
    // 思考深度在弹窗底部一排分段里，点一下就生效，弹窗留着。
    assert.equal(await page.locator('.composer-thinking-menu').count(), 0)
    const depth = menu.locator('.composer-thinking-options')
    await depth.getByRole('menuitemradio', { name: '较高', exact: true }).hover()
    assert.equal(await menu.locator('.composer-menu-model-row[data-highlighted]').count(), 0, '悬停深度不高亮模型名称')
    // 延迟偏好保存，覆盖瞬时回调会漏掉的临时禁用闪烁。
    await page.evaluate(async () => {
      const { useSettings } = await import('/src/features/settings/store.ts')
      const remember = useSettings.getState().rememberThinking
      window.releaseThinkingSave = null
      useSettings.setState({ rememberThinking: async (...args) => {
        await new Promise(resolve => { window.releaseThinkingSave = resolve })
        useSettings.setState({ rememberThinking: remember })
        return remember(...args)
      } })
      window.thinkingRows = [...document.querySelectorAll('.composer-menu-model-row')]
      window.thinkingOpacities = window.thinkingRows.map(row => getComputedStyle(row).opacity)
    })
    const beforeSaving = await menu.boundingBox()
    await depth.getByRole('menuitemradio', { name: '较高', exact: true }).click()
    await page.waitForFunction(() => typeof window.releaseThinkingSave === 'function')
    assert.deepEqual(await menu.boundingBox(), beforeSaving, '保存期间弹层位置和尺寸不变')
    assert.equal(await menu.evaluate(el => [...el.querySelectorAll('.composer-menu-model-row')].every((row, index) =>
      row === window.thinkingRows[index] && getComputedStyle(row).opacity === window.thinkingOpacities[index] && row.hasAttribute('data-disabled'))), true, '模型行保持节点和明度，仍禁止重复操作')
    await page.evaluate(() => window.releaseThinkingSave())
    await page.waitForFunction(() => !document.querySelector('.composer-model-menu[data-selecting]'))

    await page.waitForFunction(() => document.querySelector('.composer-thinking-options [aria-checked="true"]')?.textContent === '较高')
    assert.ok(await menu.isVisible(), '调深度后弹窗留着')
    assert.match(await trigger.getAttribute('title'), /思考深度: 较高/)
    assert.equal(await trigger.locator('.composer-model-depth').count(), 0, '工具栏只放模型名')
    assert.equal(await menu.locator('.composer-menu-model-row[data-highlighted]').count(), 0, '保存深度后模型名称不高亮')
    await depth.getByRole('menuitemradio', { name: '较高', exact: true }).focus()
    assert.equal(await menu.locator('[role="menuitemradio"][data-highlighted]').count(), 1, '只有当前深度项高亮')
    await page.keyboard.press('ArrowDown')
    assert.equal(await depth.getByRole('menuitemradio', { name: '更高', exact: true }).evaluate(el => el === document.activeElement), true, '深度按钮继续参与同一菜单的键盘导航')
    await contained()
    await page.screenshot({ path: join(output, `${scene}-${theme}-${width}-thinking.png`) })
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
      assert.ok(await list.evaluate(el => el.scrollHeight > el.clientHeight), `${name}列表必须足够长以覆盖滚动场景`)
      await list.hover()
      await page.mouse.wheel(0, 10000)
      await page.waitForFunction(() => {
        const el = document.querySelector('.composer-model-menu[data-open] .composer-model-list')
        return el.scrollTop > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 1
      })
    }
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'hidden' })
  }
  // -- 矮窗：真实会话用量与只看提示共同占位，检查内部边界和操作可达性。 --
  for (const [width, height, running, media, theme] of [[1180, 600, false, true, 'light'], [1180, 400, false, true, 'light'], [390, 400, true, true, 'dark'], [1180, 300, true, false, 'dark'], [1180, 600, false, true, 'century-blue'], [390, 400, true, true, 'century-blue'], [1180, 600, false, true, 'textured-gray'], [390, 400, true, true, 'textured-gray']]) {
    await page.setViewportSize({ width, height })
    await page.goto(`${server.resolvedUrls.local[0]}test/session-controls-preview.html?scene=session&idle${media ? '&media-models' : ''}&background&theme=${theme}`)
    await page.locator('.composer-model').waitFor()
    await page.evaluate(async running => {
      const { useSessions } = await import('/src/features/sessions/store.ts')
      useSessions.setState(state => ({ views: { ...state.views, 'preview-session': { ...state.views['preview-session'], status: running ? 'running' : 'idle', context: { used: 110000, size: 128000 } } } }))
    }, running)
    await page.locator('.composer-model').click()
    await menu.waitFor()
    await contained()
    const regions = await menu.evaluate(el => ['.composer-model-search', '.composer-model-list', '.composer-model-thinking', '.composer-model-context-usage', '.composer-model-manage'].map(selector => {
      const box = el.querySelector(selector).getBoundingClientRect()
      return { selector, top: box.top, bottom: box.bottom, height: box.height }
    }))
    for (let i = 1; i < regions.length; i++) {
      assert.ok(regions[i].height > 0 && regions[i].top >= regions[i - 1].bottom - 1, `${width}×${height}：${regions[i].selector} 不与上一块重叠`)
    }
    if (await menu.evaluate(el => el.scrollHeight > el.clientHeight)) {
      // 鼠标留在列表上：列表到底后继续滚动，应能到达整窗底部。
      const list = menu.locator('.composer-model-list')
      await list.hover()
      for (let gesture = 0; gesture < 3; gesture++) {
        await page.mouse.wheel(0, 10000)
        // 分开滚轮手势，避免 Chromium 的滚动锁定把后续事件继续交给已到底的列表。
        await page.waitForTimeout(120)
      }
      assert.ok(await menu.evaluate(el => {
        return el.scrollTop > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 1
      }), `${width}×${height}：列表到底后滚轮继续滚动整窗；${await menu.evaluate(el => JSON.stringify({ top: el.scrollTop, height: el.clientHeight, content: el.scrollHeight }))}`)
    }
    for (const selector of ['.composer-model-compact', '.composer-model-manage']) {
      const action = menu.locator(selector)
      await action.scrollIntoViewIfNeeded()
      assert.ok(await action.evaluate(el => {
        const box = el.getBoundingClientRect(), popup = el.closest('[role="menu"]').getBoundingClientRect()
        return box.top >= popup.top && box.bottom <= popup.bottom && (el.getAttribute('aria-disabled') === 'true' || el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)))
      }), `${width}×${height}：${selector} 可滚动到菜单内，且未被遮挡`)
    }
    await page.screenshot({ path: join(output, `session-${theme}-${width}-${height}-context.png`) })
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'hidden' })
  }
  assert.deepEqual(errors, [])
  console.log(`模型分类浏览器验收通过；截图：${output}`)
} finally {
  await browser?.close()
  await server.close()
}

// 真实帧采样：确认滑动发生且最终停在选中按钮，不只检查 transition 声明。
async function depthMotion(page) {
  return page.evaluate(async () => {
    const group = document.querySelector('.composer-thinking-options')
    const indicator = group.querySelector('.composer-thinking-indicator')
    const positions = new Set([indicator.getBoundingClientRect().x])
    ;[...group.querySelectorAll('.composer-thinking-option')].find(item => item.textContent === '较低').click()
    const start = performance.now()
    while (performance.now() - start < 400) {
      await new Promise(requestAnimationFrame)
      positions.add(indicator.getBoundingClientRect().x)
    }
    const final = indicator.getBoundingClientRect()
    const target = group.querySelector('[aria-checked="true"]').getBoundingClientRect()
    return { positions: positions.size, finalLeft: final.x, targetLeft: target.x, finalWidth: final.width, targetWidth: target.width }
  })
}

// -- 目录刷新：资源 ID 和选中档位不变，但可选档位由六档变成三档。 --
async function checkThinkingCatalogRefresh(page) {
  await page.evaluate(async () => {
    const { useSettings } = await import('/src/features/settings/store.ts')
    const config = useSettings.getState().config
    window.thinkingCatalog = config.models.all
    useSettings.setState({ config: { ...config, models: { ...config.models, all: config.models.all.map(model =>
      model.id === 'grok' ? { ...model, model: 'kimi-k3', protocol: 'anthropic' } : model) } } })
  })
  try {
    await page.waitForFunction(() => document.querySelectorAll('.composer-thinking-option').length === 3)
    // 等一帧让 ResizeObserver 完成，避免只核对 React 刚提交的瞬间。
    const aligned = await page.evaluate(async () => {
      await new Promise(requestAnimationFrame)
      await new Promise(requestAnimationFrame)
      const indicator = document.querySelector('.composer-thinking-indicator').getBoundingClientRect()
      const selected = document.querySelector('.composer-thinking-option[aria-checked="true"]').getBoundingClientRect()
      return Math.abs(indicator.x - selected.x) <= 1 && Math.abs(indicator.width - selected.width) <= 1
    })
    assert.equal(aligned, true, '同一模型刷新可选档位后，底板重新对齐')
    await page.evaluate(async () => {
      const { useSettings } = await import('/src/features/settings/store.ts')
      const config = useSettings.getState().config
      const reasoning = { supported_efforts: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'], default_effort: 'high' }
      useSettings.setState({ config: { ...config, models: { ...config.models, all: window.thinkingCatalog.map(model => {
        if (model.id === 'deepseek-mine') return { ...model, supports_reasoning: false }
        if (model.id === 'grok' || model.id === 'deepseek-team') return { ...model, supports_reasoning: true, reasoning }
        return model
      }) } } })
    })
    const options = page.locator('.composer-thinking-option')
    await options.nth(6).waitFor()
    assert.equal(await options.count(), 7)
    assert.equal(await options.evaluateAll(items => items.every(item => item.scrollWidth <= item.clientWidth + 1)), true, '七个档位都应完整可读')
    assert.equal(await options.evaluateAll(items => new Set(items.map(item => item.offsetTop)).size), 1, '七档在同一行')
    const selected = page.locator('.composer-thinking-option[aria-checked="true"]')
    assert.equal(await selected.textContent(), '较低')
    const menu = page.locator('.composer-model-menu[data-open]')
    const switchTo = async (category, name) => {
      await menu.locator(`.composer-menu-model-row[data-category="${category}"]`).filter({ has: page.getByText(name, { exact: true }) }).click()
      await menu.waitFor({ state: 'hidden' })
      await page.locator('.composer-model').click()
      await menu.waitFor()
    }
    await switchTo('team', 'deepseek-v4-flash')
    assert.equal(await selected.textContent(), '较高', '无偏好时直接选中模型默认值')
    assert.equal(await menu.getByText(/默认思考强度/).count(), 0)
    await menu.screenshot({ path: join(output, 'seven-depths-inline.png') })
    const viewport = page.viewportSize()
    await selected.focus()
    await page.setViewportSize({ ...viewport, width: 240 })
    const compact = menu.locator('.composer-thinking-trigger')
    await compact.waitFor()
    assert.match(await compact.textContent(), /思考深度.*较高/)
    assert.ok(await compact.evaluate(el => el === document.activeElement), '聚焦的档位收起后，键盘留在思考深度入口')
    await page.keyboard.press('ArrowRight')
    const sub = page.locator('.composer-thinking-menu')
    await sub.waitFor()
    const subBox = await sub.boundingBox()
    assert.ok(subBox && subBox.x >= -1 && subBox.x + subBox.width <= 241, '窄窗子菜单完整可见')
    assert.equal(await sub.getByRole('menuitemradio').count(), 7)
    await sub.getByRole('menuitemradio', { name: '中等', exact: true }).click()
    await sub.getByRole('menuitemradio', { name: '中等', checked: true }).waitFor()
    await page.keyboard.press('Escape')
    await sub.waitFor({ state: 'hidden' })
    assert.equal(await menu.isVisible(), true)
    assert.match(await compact.textContent(), /思考深度.*中等/)
    await compact.click()
    await sub.getByRole('menuitemradio', { checked: true }).focus()
    await page.setViewportSize(viewport)
    await selected.waitFor()
    assert.equal(await selected.textContent(), '中等')
    assert.ok(await selected.evaluate(el => el === document.activeElement), '子菜单展开为分段时，焦点回到生效档位')
    const setLocale = locale => page.evaluate(async code => (await import('/src/shared/i18n/index.ts')).setLocale(code), locale)
    const search = menu.getByRole('textbox')
    await search.focus()
    await setLocale('ru-RU')
    await compact.waitFor()
    assert.ok(await search.evaluate(el => el === document.activeElement), '切换布局不会抢走搜索框焦点')
    await compact.click()
    await page.locator('.composer-thinking-menu').getByRole('menuitemradio', { checked: true }).waitFor()
    await page.keyboard.press('Escape')
    await setLocale('zh-CN')
    await selected.waitFor()
    assert.equal(await selected.textContent(), '中等')
    await switchTo('mine', 'deepseek-flash')
    assert.equal(await selected.textContent(), '关闭')
    await menu.getByRole('menuitemradio', { name: '中等', exact: true }).click()
    await menu.getByRole('menuitemradio', { name: '中等', checked: true }).waitFor()
    await switchTo('mine', 'grok-4.7')
    assert.equal(await selected.textContent(), '较低')
  } finally {
    await page.evaluate(async () => {
      const { useSettings } = await import('/src/features/settings/store.ts')
      const config = useSettings.getState().config
      useSettings.setState({ config: { ...config, models: { ...config.models, all: window.thinkingCatalog } } })
      delete window.thinkingCatalog
    })
  }
}
