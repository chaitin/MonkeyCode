/**
 * [INPUT]: 真实会话预览、设计/普通会话投影、工作台样式与 Chromium 命中检测。
 * [OUTPUT]: 验证真实四主题的四边抓手、默认尺寸的停靠预览、壁纸切换的单层外框与窄屏侧栏入口；对话栏拉到 320/360/420px 时工具栏完整可见；验证尺寸上下限、键盘响应及输入框展开。
 * [POS]: 手动浏览器回归：node apps/web/test/workspace-chat-dock.browser.mjs；截图写临时目录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { listenViteServer } from './helpers/vite-server.mjs'
import { verifyDefaultDockPreview, verifyWorkspaceWallpaper } from './helpers/workspace-layout.mjs'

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

async function inspectGrip(page, side = 'left') {
  const selector = '.workspace-chat-resize-handle'
  const handle = page.locator(selector)
  await handle.waitFor({ state: 'visible' })
  await handle.hover()
  const metrics = await page.evaluate(({ selector, side }) => {
    const handle = document.querySelector(selector), rect = handle.getBoundingClientRect()
    const chat = document.querySelector('.session-workspace-chat').getBoundingClientRect()
    const tools = document.querySelector('.session-workspace-tools').getBoundingClientRect()
    const vertical = side === 'left' || side === 'right'
    const center = vertical ? rect.x + rect.width / 2 : rect.y + rect.height / 2
    const gap = side === 'left' ? [chat.right, tools.left] : side === 'right' ? [tools.right, chat.left]
      : side === 'top' ? [chat.bottom, tools.top] : [tools.bottom, chat.top]
    const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2
    return {
      center, gap, markWidth: getComputedStyle(handle, '::after').width, markHeight: getComputedStyle(handle, '::after').height,
      hits: [-3, 0, 3].map(offset => document.elementFromPoint(x + (vertical ? offset : 0), y + (vertical ? 0 : offset)) === handle),
    }
  }, { selector, side })
  assert.ok(Math.abs(metrics.center - (metrics.gap[0] + metrics.gap[1]) / 2) <= 1, `${side} 抓手应位于两栏间隙中点：${JSON.stringify(metrics)}`)
  assert.ok(metrics.center - 2 >= metrics.gap[0] && metrics.center + 2 <= metrics.gap[1], `${side} 的 4px 抓手应完整位于间隙内`)
  assert.deepEqual(metrics.hits, [true, true, true], `${side} 抓手两侧的命中区均可拖动，不能被卡片裁切`)
  assert.equal(metrics.markWidth, side === 'left' || side === 'right' ? '4px' : '32px')
  assert.equal(metrics.markHeight, side === 'left' || side === 'right' ? '32px' : '4px')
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
    await page.goto(`http://127.0.0.1:${server.port}/test/session-controls-preview.html?scene=design-session&idle&background&theme=${theme}`)
    await page.locator('.session-workspace-chat').waitFor()
    await page.evaluate(() => document.fonts.ready)
    const design = await page.evaluate(async () => {
      const { useSessions } = await import('/src/features/sessions/store.ts')
      const view = useSessions.getState().views['preview-session']
      useSessions.setState(state => ({ views: { ...state.views, [view.id]: { ...view, design: undefined } } }))
      return view.design
    })
    await page.locator('.session-workspace').waitFor()
    await openFiles(page)
    await page.locator('.workspace-chat-dock-handle').focus()
    await page.keyboard.press('ArrowLeft')
    await inspectGrip(page)
    await verifyWorkspaceWallpaper(page)
    await verifyDefaultDockPreview(page)
    await page.locator('.workspace-chat-dock-handle').focus()
    await page.keyboard.press('ArrowLeft')

    // 同一会话第一次切入设计专家时获得设计投影，共享工作区及对话节点保持不变。
    await page.evaluate(async design => {
      const { useSessions } = await import('/src/features/sessions/store.ts')
      useSessions.setState(state => ({ views: { ...state.views, 'preview-session': { ...state.views['preview-session'], design } } }))
    }, design)
    await page.locator('.session-workspace-chat').waitFor()
    await openFiles(page)
    // 对话栏拉到最窄：工具栏图标整颗可见，不被左侧工具区裁掉半个，按钮互不重叠，也不跑出卡片。
    for (const width of [320, 360, 420]) {
      const chat = await page.locator('.session-workspace-chat').boundingBox()
      const grip = await page.locator('.workspace-chat-resize-handle').boundingBox()
      const x = grip.x + grip.width / 2, y = grip.y + grip.height / 2
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + width - chat.width, y, { steps: 4 })
      await page.mouse.up()
      await page.waitForFunction(width => Math.abs(document.querySelector('.session-workspace-chat').getBoundingClientRect().width - width) < 2, width)
      const toolbar = await page.evaluate(() => {
        const composer = document.querySelector('.session-workspace-chat .conversation-composer')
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
      await page.locator('.session-workspace-chat .composer-frame').screenshot({ path: join(output, `${theme}-toolbar-${width}.png`), animations: 'disabled' })
    }
    for (const [side, key] of [['left', 'ArrowLeft'], ['right', 'ArrowRight'], ['top', 'ArrowUp'], ['bottom', 'ArrowDown']]) {
      await page.locator('.workspace-chat-dock-handle').focus()
      await page.keyboard.press(key)
      const handle = await inspectGrip(page, side)
      const before = Number(await handle.getAttribute('aria-valuenow'))
      const vertical = side === 'left' || side === 'right'
      await handle.focus()
      await page.keyboard.press(side === 'left' ? 'ArrowRight' : side === 'right' ? 'ArrowLeft' : side === 'top' ? 'ArrowDown' : 'ArrowUp')
      if (before) assert.ok(Number(await handle.getAttribute('aria-valuenow')) > before, '键盘仍能增大对话栏')
      const rect = await handle.boundingBox(), x = rect.x + rect.width / 2, y = rect.y + rect.height / 2
      const direction = side === 'left' || side === 'top' ? 1 : -1
      const size = await page.locator('.session-workspace-chat').boundingBox()
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + (vertical ? direction * 32 : 0), y + (vertical ? 0 : direction * 32), { steps: 4 })
      await page.mouse.up()
      const resized = await page.locator('.session-workspace-chat').boundingBox()
      assert.ok((vertical ? resized.width - size.width : resized.height - size.height) > 20, '间隙内拖动能调整对话栏尺寸')
      await inspectGrip(page, side)
      const grow = side === 'left' ? 'ArrowRight' : side === 'right' ? 'ArrowLeft' : side === 'top' ? 'ArrowDown' : 'ArrowUp'
      const shrink = side === 'left' ? 'ArrowLeft' : side === 'right' ? 'ArrowRight' : side === 'top' ? 'ArrowUp' : 'ArrowDown'
      const readSize = () => page.locator('.session-workspace-chat').evaluate((chat, vertical) => {
        const rect = chat.getBoundingClientRect()
        return { actual: vertical ? rect.width : rect.height, saved: parseFloat(vertical ? chat.style.width : chat.style.height) }
      }, vertical)
      await handle.focus()
      for (let step = 0; step < 40; step++) await page.keyboard.press(grow)
      const maximum = await readSize()
      assert.ok(Math.abs(maximum.actual - maximum.saved) < 1, `${theme}/${side}: 保存值必须等于实际尺寸`)
      await page.keyboard.press(shrink)
      assert.ok(Math.abs(maximum.actual - (await readSize()).actual - 24) < 1, `${theme}/${side}: 反向缩小立即生效`)
      for (let step = 0; step < 40; step++) await page.keyboard.press(shrink)
      assert.equal((await readSize()).actual, vertical ? 320 : 220)
      await page.locator('.composer-expand').click()
      await page.locator('.conversation-composer[data-expanded]').waitFor()
      const expanded = await page.evaluate(() => {
        const frame = document.querySelector('.conversation-composer[data-expanded] .composer-frame').getBoundingClientRect()
        const toolbar = document.querySelector('.conversation-composer[data-expanded] .composer-toolbar').getBoundingClientRect()
        const workspace = document.querySelector('.session-workspace-shell').getBoundingClientRect()
        return { height: frame.height, width: frame.width, fits: toolbar.top >= frame.top && toolbar.bottom <= frame.bottom && frame.left >= workspace.left && frame.right <= workspace.right && frame.top >= workspace.top && frame.bottom <= workspace.bottom }
      })
      assert.ok(expanded.fits && expanded.height >= 400 && expanded.width > 500, `${theme}/${side}: 展开后使用工作区并完整显示工具栏 ${JSON.stringify(expanded)}`)
      await page.keyboard.press('Escape')
      await page.screenshot({ path: join(output, `${theme}-${side}.png`), animations: 'disabled' })
    }

    await page.locator('.workspace-chat-dock-handle').focus()
    await page.keyboard.press('ArrowLeft')
    assert.ok(await page.locator('.session-workspace-chat').evaluate(chat => {
      const radius = getComputedStyle(chat).borderTopLeftRadius
      return getComputedStyle(chat.querySelector('.session-page-header')).borderTopLeftRadius === radius
        && getComputedStyle(chat.querySelector('.chat-body')).borderBottomLeftRadius === radius
    }), '页头和正文仍沿用卡片圆角')
    await page.locator('.composer-expand').click()
    await page.locator('.conversation-composer[data-expanded] .composer-frame').waitFor()
    await page.locator('.composer-expand').click()
    await page.locator('.conversation-composer[data-expanded]').waitFor({ state: 'detached' })
    await inspectGrip(page)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.locator('.workspace-chat-resize-handle').waitFor({ state: 'hidden' })
    await page.locator('[data-slot="page-header"] [data-slot="sidebar-trigger"]').click()
    await page.locator('[data-slot="sidebar"][data-mobile="true"]').waitFor({ state: 'visible' })
    await page.close()
  }
  assert.deepEqual(errors, [])
  process.stdout.write(`统一工作区抓手回归通过；截图：${output}\n`)
} finally {
  await browser?.close()
  await server.close()
}
