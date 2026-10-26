/**
 * [INPUT]: 依赖真实审批卡、底栏权限切换、生产 CSS 与隔离预览运行时。
 * [OUTPUT]: 验证用途、详情、自适应布局、卡片授权效果提示、底栏模式对照与单击和键盘切换、业务问题保留，并保存四种主题的卡片截图。
 * [POS]: 审批体验浏览器回归；node apps/web/test/permissions.browser.mjs，不执行工具或访问用户会话。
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
const output = mkdtempSync(join(tmpdir(), 'monkeyai-permissions-'))
const server = await createServer({ root: web, configFile: join(web, 'vite.config.ts'), logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } })
let browser
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '需要本机 Chromium 或 CHROME_PATH')
  browser = await chromium.launch({ executablePath, headless: true })
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const url = values => {
    const target = new URL('/test/ui-consistency-preview.html', server.resolvedUrls.local[0])
    target.search = new URLSearchParams({ scene: 'permission', ...values }).toString()
    return target.href
  }
  for (const theme of ['light', 'dark', 'century-blue', 'textured-gray']) for (const width of [920, 390]) {
    const english = theme === 'dark'
    await page.setViewportSize({ width, height: 850 })
    await page.goto(url({ theme, lang: english ? 'en' : 'zh' }))
    const card = page.locator('[data-interaction="approval"]')
    await card.waitFor()
    await page.evaluate(() => document.fonts.ready)
    assert.equal(await card.locator('[data-permission-purpose]').textContent(), '启动本地静态服务器')
    assert.equal(await card.locator('details').evaluate(node => node.open), false)
    assert.equal(await card.getByRole('button', { name: /总是允许|Always allow/ }).count(), 0)
    assert.deepEqual(await card.locator('.permission-actions button').allTextContents(), english ? ['Allow once', 'Reject'] : ['允许这次', '拒绝'])
    const trust = card.getByRole('button', { name: english ? 'Trust this chat' : '完全信任此对话', exact: true })
    assert.equal(await trust.evaluate(node => node.closest('.permission-actions')), null)
    assert.equal(await trust.getAttribute('aria-haspopup'), null, '完全信任是直接操作')
    await page.waitForFunction(expected => document.querySelector('[data-interaction="approval"]')?.getAttribute('data-permission-layout') === expected, width === 920 ? 'inline' : 'stacked')
    const actionsBox = await card.locator('.permission-actions').boundingBox(), trustBox = await trust.boundingBox()
    const bounds = await card.boundingBox()
    if (width === 920) {
      assert.ok(Math.abs(trustBox.y - actionsBox.y) <= 1, '放得下时保持同行')
      assert.ok(trustBox.x >= actionsBox.x + actionsBox.width + 20, '右侧按钮与单次决定分开')
    } else {
      assert.ok(trustBox.y >= actionsBox.y + actionsBox.height + 12, '放不下时使用底部独立分区')
      assert.ok(Math.abs(trustBox.width - (bounds.width - 2)) <= 1, '底部授权铺满卡片内宽')
      assert.ok(Math.abs(trustBox.x - (bounds.x + 1)) <= 1)
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
    assert.ok(bounds.height < 250, '默认卡片应聚焦用途和操作')
    await card.screenshot({ path: join(output, `approval-${theme}-${width}.png`) })
    await trust.hover()
    const tip = page.locator('.permission-trust-tooltip')
    await tip.waitFor()
    assert.equal(await tip.textContent(), english ? 'Lets AI edit files and run commands in this chat without asking for approval each time.' : '允许 AI 在此对话中自动修改文件、运行命令，无需每次确认。')
    assert.equal(await tip.locator('.composer-permission-mode').count(), 0, '卡片只解释本次点击的效果')
    assert.equal(await page.locator('.composer-permission').getAttribute('data-mode'), 'auto', '悬停不会授权')
    const tipBox = await tip.boundingBox()
    assert.ok(tipBox.x >= 0 && tipBox.x + tipBox.width <= width + 1, '提示不能超出窄窗')
    await tip.screenshot({ path: join(output, `trust-tip-${theme}-${width}.png`) })
    await page.mouse.move(width - 1, 849)
    await tip.waitFor({ state: 'hidden' })
    if (theme === 'light' && width === 920) {
      const originalTrust = await trust.elementHandle()
      await trust.focus()
      for (const [cardWidth, layout] of [[420, 'inline'], [350, 'stacked'], [420, 'inline']]) {
        await card.evaluate((node, value) => { node.style.width = `${value}px` }, cardWidth)
        await page.waitForFunction(expected => document.querySelector('[data-interaction="approval"]')?.getAttribute('data-permission-layout') === expected, layout)
      }
      await card.locator('button').evaluateAll(nodes => nodes.forEach(node => { node.style.fontSize = '20px' }))
      await page.waitForFunction(() => document.querySelector('[data-interaction="approval"]')?.getAttribute('data-permission-layout') === 'stacked')
      await card.locator('button').evaluateAll(nodes => nodes.forEach(node => { node.style.fontSize = '' }))
      await page.waitForFunction(() => document.querySelector('[data-interaction="approval"]')?.getAttribute('data-permission-layout') === 'inline')
      assert.equal(await originalTrust.evaluate(node => node === document.querySelector('.permission-trust') && node === document.activeElement), true, '分栏和字号变化不重建按钮或丢失焦点')
      await card.evaluate(node => { node.style.width = '' })
      await page.locator('summary').focus()
    }
    await card.locator('summary').click()
    assert.ok(await card.locator('pre').filter({ hasText: 'python3 -m http.server' }).isVisible())
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, '展开后的命令不能撑破窄栏')
    await card.locator('summary').click()
    const permission = page.locator('.composer-permission')
    assert.equal(await permission.getAttribute('aria-haspopup'), null, '底栏保持直接切换')
    await permission.hover()
    const composerTip = page.locator('.composer-permission-tooltip')
    await composerTip.waitFor()
    assert.equal(await composerTip.locator('.composer-permission-mode').count(), 2, '底栏保留两种模式的对照')
    assert.match(await composerTip.locator('[data-current] dt').textContent(), english ? /Ask when needed.*Current/ : /按需确认.*当前/)
    assert.equal(await permission.getAttribute('data-mode'), 'auto', '悬停查看两种模式不改变权限')
    await page.mouse.move(width - 1, 849)
    await composerTip.waitFor({ state: 'hidden' })
    await trust.click()
    await card.waitFor({ state: 'detached' })
    assert.equal(await page.getByRole('menu').count(), 0, '点击完全信任直接生效')
    assert.equal(await permission.getAttribute('data-mode'), 'bypassPermissions')
    assert.ok(await page.getByText('页面使用哪一种配色？', { exact: true }).isVisible(), '完全信任不能代答业务问题')
    assert.equal(await page.getByRole('textbox', { name: '消息草稿' }).inputValue(), '保留未发送的草稿')
    await permission.focus()
    await page.keyboard.press('Space')
    assert.equal(await permission.getAttribute('data-mode'), 'auto')
    await permission.click()
    assert.equal(await permission.getAttribute('data-mode'), 'bypassPermissions', '鼠标单击直接切换')
    await permission.press('Enter')
    assert.equal(await permission.getAttribute('data-mode'), 'auto', '键盘回车直接切回')
    assert.equal(await page.getByRole('menu').count(), 0)
  }
  await page.setViewportSize({ width: 390, height: 850 })
  await page.goto(url({ theme: 'light', purpose: 'Run rendering + logic harness' }))
  await page.locator('[data-permission-purpose]').waitFor()
  await page.evaluate(() => document.fonts.ready)
  await page.locator('[data-interaction="approval"]').screenshot({ path: join(output, 'approval-harness-390.png') })
  await page.goto(url({ theme: 'light', purpose: 'missing' }))
  await page.locator('[data-permission-purpose]').waitFor()
  assert.equal(await page.locator('[data-permission-purpose]').textContent(), '执行命令')
  assert.deepEqual(errors, [])
  process.stdout.write(`审批卡授权提示与底栏直接切换验证通过；截图：${output}\n`)
} finally {
  await browser?.close()
  await server.close()
}
