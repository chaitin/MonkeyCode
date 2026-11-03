/**
 * [INPUT]: 依赖真实会话预览、生产输入框、Playwright 与隔离 Vite 服务器。
 * [OUTPUT]: 验证三条输入前后浏览与计数、原稿与历史修改保护、点击定位、重发、附件和中英文提示；检查普通、设计、窄窗及展开时历史提示可见且完整位于视口内，保存主题截图。
 * [POS]: node apps/web/test/composer-recall.browser.mjs；WEB_PREVIEW_URL 可复用本机服务，演示不调用模型。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { listenViteServer } from './helpers/vite-server.mjs'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright')
const root = fileURLToPath(new URL('..', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-composer-recall-'))
const server = process.env.WEB_PREVIEW_URL ? null : await listenViteServer({ root, configFile: join(root, 'vite.config.ts'), cacheDir: join(output, 'vite-cache'), logLevel: 'error' })
const origin = process.env.WEB_PREVIEW_URL ?? `http://127.0.0.1:${server.port}`
const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
let browser
try {
  assert.ok(executablePath, '需要 Chromium 或 Chrome')
  browser = await chromium.launch({ executablePath, headless: true })
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' })
  page.setDefaultTimeout(20000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', route => /^https?:/.test(route.request().url()) && !route.request().url().startsWith(origin) ? route.abort() : route.continue())
  const input = page.locator('textarea.composer-input')
  const hint = page.locator('.composer-key-hint')
  const original = '把首页输入框改成两行。\n保留现有的附件入口和模型选择。'
  const middle = '附件入口放在左上角，模型选择放在底部。'
  const oldest = '给首页加一个任务输入框。'
  const open = async (suffix = '') => {
    await page.goto(`${origin}/test/session-controls-preview.html?scene=session&recall&background&theme=light${suffix}`)
    await input.waitFor()
    await input.focus()
  }
  const value = async text => {
    await page.waitForFunction(text => document.querySelector('textarea.composer-input')?.value === text, text)
    assert.equal(await input.inputValue(), text)
  }
  const visibleHint = async (pattern, scenario) => {
    assert.equal(await hint.isVisible(), true, `${scenario}: 历史提示必须可见`)
    assert.match(await hint.innerText(), pattern, scenario)
    assert.equal(await hint.evaluate(element => {
      const rect = element.getBoundingClientRect()
      return rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth + 1 && rect.bottom <= innerHeight + 1 && element.scrollWidth <= element.clientWidth + 1
    }), true, `${scenario}: 历史提示必须完整显示，不能溢出或落在视口外`)
  }
  await open()
  assert.match(await hint.innerText(), /↑ 浏览输入历史/)
  await page.screenshot({ path: join(output, 'empty.png') })
  await input.press('ArrowUp')
  await value(original)
  assert.match(await hint.innerText(), /历史 1\/3.*↓ 返回空草稿/)
  assert.equal(await input.evaluate(field => field.selectionStart), original.length)
  await page.screenshot({ path: join(output, 'recalled.png') })
  await input.press('ArrowUp')
  await value(middle)
  assert.match(await hint.innerText(), /历史 2\/3.*↓ 更新/)
  await page.screenshot({ path: join(output, 'history-2-of-3.png') })
  await input.press('ArrowUp')
  await value(oldest)
  assert.match(await hint.innerText(), /历史 3\/3/)
  await input.press('ArrowUp')
  await value(oldest)
  await input.press('ArrowDown')
  await value(middle)
  await input.press('ArrowDown')
  await value(original)
  await input.press('ArrowDown')
  await value('')
  // -- 用户自己写的草稿始终属于编辑态，反复按方向键不能换成历史或清空。 --
  const ownDraft = '我自己输入的内容\n还没有写完'
  await input.fill(ownDraft)
  for (const key of ['ArrowUp', 'ArrowDown', 'ArrowDown']) { await input.press(key); await value(ownDraft) }
  await input.fill('')
  // -- 修饰键与输入法仍归原生输入；重复按键不启动召回。 --
  for (const key of ['Shift+ArrowUp', 'Control+ArrowUp', 'Alt+ArrowUp', 'Meta+ArrowUp']) {
    await input.press(key)
    await value('')
  }
  for (const options of [{ isComposing: true }, { keyCode: 229 }, { repeat: true }]) {
    const handled = await input.evaluate((field, options) => !field.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true, ...options })), options)
    assert.equal(handled, false)
    await value('')
  }
  await input.press('ArrowUp')
  await value(original)
  // -- 多行编辑和选区优先；光标不在末尾时 Down 不清空正文。 --
  await input.evaluate(field => field.setSelectionRange(0, 0))
  await input.press('ArrowDown')
  await value(original)
  await input.fill('')
  await input.press('ArrowUp')
  await input.press('ArrowUp')
  await value(middle)
  const edited = middle.replace('左上角', '右上角') + '\n这一句是我刚刚补充的。'
  await input.fill(edited)
  for (const key of ['ArrowDown', 'ArrowDown', 'ArrowUp']) { await input.press(key); await value(edited) }
  assert.doesNotMatch(await hint.innerText(), /历史/)
  await page.screenshot({ path: join(output, 'edited-preserved.png') })
  await input.press('Enter')
  await value('')
  await page.getByText(edited, { exact: true }).waitFor()
  await input.press('ArrowUp')
  await value(edited)
  assert.match(await hint.innerText(), /历史 1\/4/)
  await page.screenshot({ path: join(output, 'resent.png') })
  // -- 普通附件随正文召回；返回空稿一并移除，手动移除附件则进入编辑态。 --
  await input.press('ArrowDown')
  await value('')
  await input.press('ArrowUp')
  await input.click()
  await input.press('End')
  await input.press('ArrowDown')
  await value(edited)
  assert.doesNotMatch(await hint.innerText(), /历史/)
  await open('&attachment')
  await input.press('ArrowUp')
  await value(original)
  assert.equal(await page.locator('.composer-file-name').innerText(), '需求说明.md')
  await input.press('ArrowUp')
  await value(middle)
  assert.equal(await page.locator('.composer-file-name').count(), 0)
  await input.press('ArrowDown')
  await value(original)
  assert.equal(await page.locator('.composer-file-name').innerText(), '需求说明.md')
  await input.press('ArrowDown')
  await value('')
  assert.equal(await page.locator('.composer-file-name').count(), 0)
  await input.press('ArrowUp')
  await page.locator('.composer-file-remove').click()
  await input.focus()
  await input.press('ArrowDown')
  await value(original)
  await open('&lang=en')
  assert.match(await hint.innerText(), /Browse input history/)
  await input.press('ArrowUp')
  assert.match(await hint.innerText(), /Back to empty draft/)
  await input.press('ArrowUp')
  assert.match(await hint.innerText(), /History 2\/3.*Newer/)
  await page.goto(`${origin}/test/session-controls-preview.html?scene=session&recall&background&theme=dark`)
  await input.waitFor()
  await input.press('ArrowUp')
  await value(original)
  await page.screenshot({ path: join(output, 'dark.png') })
  await page.setViewportSize({ width: 480, height: 900 })
  await open()
  await input.press('ArrowUp')
  await value(original)
  await visibleHint(/历史 1\/3.*↓ 返回空草稿/, '窄窗口')
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
  await page.screenshot({ path: join(output, 'narrow.png') })
  // -- 同一提示覆盖设计布局和展开态；英文窄窗需要换行，结束浏览后恢复普通提示。 --
  for (const scene of ['session', 'design-session']) {
    for (const width of [1280, 480]) {
      for (const expanded of [false, true]) {
        const english = width === 480
        const theme = expanded ? 'dark' : 'light'
        const scenario = `${scene}-${width}-${expanded ? 'expanded' : 'collapsed'}`
        await page.setViewportSize({ width, height: 900 })
        await page.goto(`${origin}/test/session-controls-preview.html?scene=${scene}&recall&background&theme=${theme}&lang=${english ? 'en' : 'zh-CN'}`)
        await input.waitFor()
        if (expanded) await page.getByRole('button', { name: english ? 'Expand input' : '展开输入框', exact: true }).click()
        await input.focus()
        await input.press('ArrowUp')
        await value(original)
        await visibleHint(english ? /History 1\/3.*Back to empty draft/ : /历史 1\/3.*↓ 返回空草稿/, scenario)
        await input.press('ArrowUp')
        await value(middle)
        await visibleHint(english ? /History 2\/3.*Newer/ : /历史 2\/3.*↓ 更新/, scenario)
        await page.screenshot({ path: join(output, `${scenario}.png`) })
        await input.press('ArrowDown')
        await input.press('ArrowDown')
        await value('')
        assert.doesNotMatch(await hint.textContent(), /历史 \d|History \d/, `${scenario}: 返回空草稿后退出浏览提示`)
        if (expanded) assert.match(await hint.textContent(), /Esc/, `${scenario}: 恢复收起输入框提示`)
        await input.press('ArrowUp')
        await input.fill('我刚补写的内容')
        await input.press('ArrowDown')
        await value('我刚补写的内容')
        assert.doesNotMatch(await hint.textContent(), /历史 \d|History \d/, `${scenario}: 编辑后退出浏览提示`)
      }
    }
  }
  assert.deepEqual(errors, [], '预览不能产生页面异常')
  console.info(`PASS: history, draft protection, attachments, IME and visible hints in normal, design, narrow and expanded layouts. Screenshots: ${output}`)
} finally {
  await browser?.close()
  await server?.close()
}
