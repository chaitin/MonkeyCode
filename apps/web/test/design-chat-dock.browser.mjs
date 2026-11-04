/**
 * [INPUT]: 真实会话预览、设计/普通会话投影、工作台样式与 Chromium 命中检测。
 * [OUTPUT]: 验证切换设计布局后，四边缩放抓手仍居中且完整可点；对话栏拉到 320/360/420px 时输入框工具栏的按钮整颗可见、不重叠、不跑出卡片；保留鼠标/键盘缩放、圆角和输入框展开。
 * [POS]: 手动浏览器回归：node apps/web/test/design-chat-dock.browser.mjs；截图写临时目录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { listenViteServer } from './helpers/vite-server.mjs'

const require = createRequire(import.meta.url), { chromium } = require('playwright')
const root = fileURLToPath(new URL('..', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-chat-dock-'))
const server = await listenViteServer({ root, configFile: join(root, 'vite.config.ts'), cacheDir: join(output, 'vite-cache'), logLevel: 'error' })

async function openFiles(page) {
  if (await page.locator('.workbench-pane[data-tool="files"]').isVisible()) return
  await page.locator('.session-page-header .workbench-tool-button').click()
  const files = page.getByRole('menuitemcheckbox', { name: '文件', exact: true })
  if (await files.getAttribute('aria-checked') !== 'true') await files.click()
  else await page.keyboard.press('Escape')
}

async function inspectGrip(page, design, side = 'left') {
  const selector = design ? '.design-chat-resize-handle' : '.workspace-stage-gap'
  const handle = page.locator(selector)
  await handle.waitFor({ state: 'visible' })
  await handle.hover()
  const metrics = await page.evaluate(({ selector, design, side }) => {
    const handle = document.querySelector(selector), rect = handle.getBoundingClientRect()
    const chat = document.querySelector(design ? '.design-session-chat' : '#conversation').getBoundingClientRect()
    const tools = document.querySelector(design ? '.design-session-canvas' : '#workspace').getBoundingClientRect()
    const vertical = side === 'left' || side === 'right'
    const center = vertical ? rect.x + rect.width / 2 : rect.y + rect.height / 2
    const gap = side === 'left' ? [chat.right, tools.left] : side === 'right' ? [tools.right, chat.left]
      : side === 'top' ? [chat.bottom, tools.top] : [tools.bottom, chat.top]
    const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2
    return {
      center, gap, markWidth: getComputedStyle(handle, '::after').width, markHeight: getComputedStyle(handle, '::after').height,
      hits: [-3, 0, 3].map(offset => document.elementFromPoint(x + (vertical ? offset : 0), y + (vertical ? 0 : offset)) === handle),
    }
  }, { selector, design, side })
  assert.ok(Math.abs(metrics.center - (metrics.gap[0] + metrics.gap[1]) / 2) <= 1, `${side} 抓手应位于两栏间隙中点：${JSON.stringify(metrics)}`)
  assert.ok(metrics.center - 1 >= metrics.gap[0] && metrics.center + 1 <= metrics.gap[1], `${side} 的 2px 抓手应完整位于间隙内`)
  assert.deepEqual(metrics.hits, [true, true, true], `${side} 抓手两侧的命中区均可拖动，不能被卡片裁切`)
  assert.equal(metrics.markWidth, side === 'left' || side === 'right' ? '2px' : '42px')
  assert.equal(metrics.markHeight, side === 'left' || side === 'right' ? '42px' : '2px')
  return handle
}

let browser
try {
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '需要本机 Chromium，可用 CHROME_PATH 指定')
  browser = await chromium.launch({ executablePath, headless: true })
  const errors = []
  for (const theme of ['light', 'dark', 'century-blue', 'textured-gray']) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2, reducedMotion: 'reduce' })
    page.setDefaultTimeout(15_000)
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(`http://127.0.0.1:${server.port}/test/session-controls-preview.html?scene=design-session&idle&theme=${theme}`)
    await page.locator('.design-session-chat').waitFor()
    await page.evaluate(() => document.fonts.ready)
    const design = await page.evaluate(async () => {
      const { useSessions } = await import('/src/features/sessions/store.ts')
      const { usePrefs } = await import('/src/shared/prefs/store.ts')
      const view = useSessions.getState().views['preview-session']
      usePrefs.setState({ designChatSide: 'left' })
      useSessions.setState(state => ({ views: { ...state.views, [view.id]: { ...view, design: undefined } } }))
      return view.design
    })
    await page.locator('.workspace-stage').waitFor()
    await openFiles(page)
    await inspectGrip(page, false)

    // 同一会话第一次切入设计专家时获得设计投影，页面会从普通分栏切到设计分栏。
    await page.evaluate(async design => {
      const { useSessions } = await import('/src/features/sessions/store.ts')
      useSessions.setState(state => ({ views: { ...state.views, 'preview-session': { ...state.views['preview-session'], design } } }))
    }, design)
    await page.locator('.design-session-chat').waitFor()
    await openFiles(page)
    // 对话栏拉到最窄：工具栏图标整颗可见，不被左侧工具区裁掉半个，按钮互不重叠，也不跑出卡片。
    for (const width of [320, 360, 420]) {
      await page.evaluate(async width => {
        const { usePrefs } = await import('/src/shared/prefs/store.ts')
        usePrefs.setState({ designChatWidth: width })
      }, width)
      await page.waitForFunction(width => Math.abs(document.querySelector('.design-session-chat').getBoundingClientRect().width - width) < 2, width)
      const toolbar = await page.evaluate(() => {
        const composer = document.querySelector('.design-session-chat .conversation-composer')
        const card = composer.querySelector('.composer-frame').getBoundingClientRect(), tools = composer.querySelector('.composer-tools').getBoundingClientRect()
        const buttons = [...composer.querySelectorAll('.composer-toolbar button')].filter(button => button.getClientRects().length).map(button => {
          const rect = button.getBoundingClientRect()
          return { name: button.getAttribute('aria-label') || button.className, left: rect.left, right: rect.right, inTools: Boolean(button.closest('.composer-tools')) }
        }).sort((a, b) => a.left - b.left)
        return { card: [card.left, card.right], toolsRight: tools.right, buttons }
      })
      assert.ok(toolbar.buttons.length >= 6, `${theme}/${width}: 工具栏至少有加号、专家、设计参数、权限、模型和发送`)
      toolbar.buttons.forEach((button, index) => {
        assert.ok(button.left >= toolbar.card[0] && button.right <= toolbar.card[1], `${theme}/${width}: ${button.name} 留在卡片内`)
        if (button.inTools) assert.ok(button.right <= toolbar.toolsRight + 0.5, `${theme}/${width}: ${button.name} 不被左侧工具区裁掉`)
        if (index) assert.ok(button.left >= toolbar.buttons[index - 1].right - 0.5, `${theme}/${width}: ${button.name} 不与前一个按钮重叠`)
      })
      await page.locator('.design-session-chat .composer-frame').screenshot({ path: join(output, `${theme}-toolbar-${width}.png`), animations: 'disabled' })
    }
    for (const [side, key] of [['left', 'ArrowLeft'], ['right', 'ArrowRight'], ['top', 'ArrowUp'], ['bottom', 'ArrowDown']]) {
      await page.locator('.design-chat-dock-handle').focus()
      await page.keyboard.press(key)
      const handle = await inspectGrip(page, true, side)
      const before = Number(await handle.getAttribute('aria-valuenow'))
      const vertical = side === 'left' || side === 'right'
      await handle.focus()
      await page.keyboard.press(side === 'left' ? 'ArrowRight' : side === 'right' ? 'ArrowLeft' : side === 'top' ? 'ArrowDown' : 'ArrowUp')
      if (before) assert.ok(Number(await handle.getAttribute('aria-valuenow')) > before, '键盘仍能增大对话栏')
      const rect = await handle.boundingBox(), x = rect.x + rect.width / 2, y = rect.y + rect.height / 2
      const direction = side === 'left' || side === 'top' ? 1 : -1
      const size = await page.locator('.design-session-chat').boundingBox()
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + (vertical ? direction * 32 : 0), y + (vertical ? 0 : direction * 32), { steps: 4 })
      await page.mouse.up()
      const resized = await page.locator('.design-session-chat').boundingBox()
      assert.ok((vertical ? resized.width - size.width : resized.height - size.height) > 20, '间隙内拖动能调整对话栏尺寸')
      await inspectGrip(page, true, side)
      await page.screenshot({ path: join(output, `${theme}-${side}.png`), animations: 'disabled' })
    }

    await page.locator('.design-chat-dock-handle').focus()
    await page.keyboard.press('ArrowLeft')
    assert.ok(await page.locator('.design-session-chat').evaluate(chat => {
      const radius = getComputedStyle(chat).borderTopLeftRadius
      return getComputedStyle(chat.querySelector('.session-page-header')).borderTopLeftRadius === radius
        && getComputedStyle(chat.querySelector('.chat-body')).borderBottomLeftRadius === radius
    }), '页头和正文仍沿用卡片圆角')
    await page.locator('.composer-expand').click()
    await page.locator('.conversation-composer[data-expanded] .composer-frame').waitFor()
    await page.locator('.composer-expand').click()
    await page.locator('.conversation-composer[data-expanded]').waitFor({ state: 'detached' })
    await inspectGrip(page, true)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.locator('.design-chat-resize-handle').waitFor({ state: 'hidden' })
    await page.close()
  }
  assert.deepEqual(errors, [])
  process.stdout.write(`设计对话抓手回归通过；截图：${output}\n`)
} finally {
  await browser?.close()
  await server.close()
}
