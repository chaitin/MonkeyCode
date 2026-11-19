/**
 * [INPUT]: 真实工作台、设置、账单、正文、白板与终端显示器，Vite 生产样式及 Chromium。
 * [OUTPUT]: 实际鼠标拖选、原生剪贴板、编辑与会话多选回归；核对混合嵌套 Markdown 列表的标记及待办换行后的文字位置，覆盖待办正文和加粗片段的复制；文件链接和行内路径拖选不误开，单击与键盘仍可打开；点进预览或对话后全选不跨区。覆盖深浅主题，截图写临时目录。
 * [POS]: 独立运行 node apps/web/test/text-selection.browser.mjs；加 --files-only 只核对文件引用；只使用合成数据，不连接真实账号或执行命令。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const require = createRequire(import.meta.url), { chromium } = require('playwright')
const root = fileURLToPath(new URL('..', import.meta.url))
const filesOnly = process.argv.includes('--files-only')
const output = mkdtempSync(join(tmpdir(), 'monkeyai-text-selection-'))
const server = await createServer({ root, configFile: join(root, 'vite.config.ts'), logLevel: 'error', server: { host: '127.0.0.1', port: 0 } })
let browser
let checks = 0
const errors = []
const clear = page => page.evaluate(() => window.getSelection()?.removeAllRanges())
async function style(locator, expected) {
  await locator.first().waitFor()
  assert.equal(await locator.first().evaluate(node => getComputedStyle(node).userSelect), expected, `${locator}: user-select`)
  checks++
}
// Range 只量文字位置；选区必须由真实鼠标拖动产生，不能用 addRange 绕过 CSS。
async function drag(page, locator, selectable = true, whole = false) {
  await locator.scrollIntoViewIfNeeded()
  await clear(page)
  const box = await locator.evaluate((node, whole) => {
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
    let text
    while ((text = walker.nextNode())) {
      if (!text.textContent.trim()) continue
      const range = document.createRange()
      range.setStart(text, 0); range.setEnd(text, whole ? text.length : Math.min(text.length, 14))
      const rects = range.getClientRects(), first = rects[0], last = rects[rects.length - 1]
      if (first?.width > 4 && first.height > 0) return { x: first.x, y: first.y, height: first.height, endX: last.right, endY: last.y + last.height / 2 }
    }
    throw new Error('没有可见文字')
  }, whole)
  await page.mouse.move(box.x + .5, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.endX - .5, box.endY, { steps: 12 })
  await page.mouse.up()
  const text = await page.evaluate(() => window.getSelection()?.toString() ?? '')
  if (Boolean(text.trim()) !== selectable) {
    await page.screenshot({ path: join(output, 'failure.png') })
    console.error(await locator.evaluate(node => ({ html: node.outerHTML, ancestors: Array.from((function* () { for (let current = node; current; current = current.parentElement) yield { tag: current.tagName, className: current.className, select: getComputedStyle(current).userSelect } })()) })))
  }
  assert.equal(Boolean(text.trim()), selectable, `${locator}: 实际拖选 ${JSON.stringify(text)}；截图 ${output}`)
  if (selectable) {
    await page.evaluate(() => navigator.clipboard.writeText('selection-test-sentinel'))
    await page.keyboard.press('ControlOrMeta+c')
    const copied = await page.evaluate(() => navigator.clipboard.readText())
    assert.notEqual(copied, 'selection-test-sentinel', `${locator}: 原生复制没有写入`)
    assert.ok(copied.trim(), `${locator}: 剪贴板保留正文`)
    if (whole) assert.equal(copied, text, `${locator}: 复制内容与选区一致`)
  }
  checks++
  return text
}
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '需要 Chromium，可用 CHROME_PATH 指定')
  browser = await chromium.launch({ executablePath, headless: true })
  for (const dark of [false, true]) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, permissions: ['clipboard-read', 'clipboard-write'] })
    const page = await context.newPage()
    page.setDefaultTimeout(10000)
    page.on('pageerror', error => errors.push(error.message))
    const suffix = dark ? '&dark' : ''
    const go = path => page.goto(`${server.resolvedUrls.local[0]}test/${path}`)
    await go(`text-selection-preview.html?fixture${suffix}`)
    await style(page.locator('h1'), 'none')
    await drag(page, page.locator('h1'), false)
    await style(page.locator('label'), 'none')
    for (const label of ['单行输入', '多行输入', '文档编辑']) {
      const input = page.getByRole('textbox', { name: label, exact: true })
      await style(input, 'text')
      await input.focus()
      await page.keyboard.press('ControlOrMeta+a')
      await page.keyboard.press('ControlOrMeta+c')
      assert.match(await page.evaluate(() => navigator.clipboard.readText()), /editable content/)
      await page.keyboard.insertText('替换后的编辑内容')
      if (label === '文档编辑') assert.equal(await input.innerText(), '替换后的编辑内容')
      else assert.equal(await input.inputValue(), '替换后的编辑内容')
      checks++
    }
    await drag(page, page.locator('[data-markdown] p').first())
    await style(page.locator('[data-markdown] .code-block-header').first(), 'none')
    await drag(page, page.locator('[data-markdown] pre code [data-content] [data-line]').first())
    await style(page.locator('[data-markdown] pre code [data-line-number-content]').first(), 'none')
    const references = page.locator('[data-markdown] .markdown-file-reference')
    assert.equal(await references.count(), 2)
    for (const reference of await references.all()) {
      await style(reference, 'text')
      assert.equal(await drag(page, reference, true, true), await reference.textContent(), '完整文件文字可直接拖选复制')
      assert.equal(await page.evaluate(() => document.documentElement.dataset.fileOpenCount ?? '0'), '0', '拖选文件文字不应打开文件')
      checks++
    }
    await references.first().focus()
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => document.documentElement.dataset.fileOpenCount === '1')
    await page.keyboard.press('Space')
    await page.waitForFunction(() => document.documentElement.dataset.fileOpenCount === '2')
    await clear(page)
    await references.first().click()
    await page.waitForFunction(() => document.documentElement.dataset.fileOpenCount === '3')
    checks += 3
    if (filesOnly) {
      await context.close()
      console.log(`通过${dark ? '深色' : '浅色'}主题的文件文字拖选、复制与打开`)
      continue
    }
    await drag(page, page.locator('[data-markdown] td').first())
    await style(page.locator('[data-markdown] .markdown-table-copy'), 'none')
    await style(page.locator('[data-nested] button'), 'none')
    await drag(page, page.locator('[data-nested] button'), false)
    await drag(page, page.locator('[data-file] .file-panel-source'))
    await drag(page, page.locator('[data-approval] .tool-text').first())
    await drag(page, page.locator('[data-approval] dd').first())
    await style(page.locator('[data-approval] dt').first(), 'none')
    await drag(page, page.locator('[data-read] .tool-code-line code').first())
    await style(page.locator('[data-read] .tool-line-number').first(), 'none')
    await drag(page, page.locator('[data-interaction="question"] p.select-text'))
    const answer = page.getByRole('radio', { name: '允许' })
    await answer.check()
    await page.getByRole('button', { name: '确认选择', exact: true }).click()
    await page.waitForFunction(() => document.documentElement.dataset.answered === 'true')
    await style(page.locator('[role="alert"]'), 'text')
    await style(page.locator('[role="alert"] button'), 'none')
    // xterm 采用自己的鼠标选区，不应依赖 DOM user-select。
    await page.locator('[data-terminal][data-ready]').waitFor()
    const screen = page.locator('[data-terminal] .xterm-screen')
    await screen.scrollIntoViewIfNeeded()
    const bounds = await screen.boundingBox()
    await page.mouse.move(bounds.x + 1, bounds.y + 7)
    await page.mouse.down()
    await page.mouse.move(bounds.x + 150, bounds.y + 7, { steps: 15 })
    await page.mouse.up()
    assert.match(await page.locator('[data-terminal-selection]').textContent(), /Terminal copy/)
    checks++
    const previewText = page.locator('[data-select-fixture="preview"] .select-text')
    const chat = page.locator('[data-select-fixture="chat"]')
    const chatText = chat.getByText('对话正文可全选', { exact: true })
    const pendingTask = chat.getByText('选出今天最重要的一件事，写清完成标准', { exact: true })
    const completedText = chat.locator('strong')
    const markers = await chat.locator('.markdown li').evaluateAll(items => items.map(item => getComputedStyle(item).listStyleType))
    assert.deepEqual(markers, ['none', 'disc', 'none', 'disc', 'none', 'decimal'], '无序待办用复选框，普通项与有序项保留各自的标记')
    const layout = await pendingTask.evaluate(node => {
      const checkbox = node.closest('li').querySelector('input[type="checkbox"]')
      const range = document.createRange()
      range.selectNodeContents(node)
      const lines = Array.from(range.getClientRects(), rect => ({ top: rect.top, left: rect.left }))
      return { lines, checkboxRight: checkbox.getBoundingClientRect().right }
    })
    assert.ok(new Set(layout.lines.map(line => line.top)).size > 1, '窄栏待办实际发生换行')
    assert.ok(layout.lines.every(line => line.left >= layout.checkboxRight), '每行文字均位于复选框右侧')
    checks += 3
    await previewText.click()
    await style(previewText, 'text')
    await style(chatText, 'none')
    await style(pendingTask, 'none')
    await style(page.getByRole('textbox', { name: '对话输入' }), 'none')
    assert.match(await drag(page, previewText), /预览正文可全选/)
    assert.equal((await drag(page, pendingTask, true, true)).trim(), '选出今天最重要的一件事，写清完成标准')
    assert.equal(await drag(page, completedText, true, true), '完成情况')
    await chatText.click()
    await style(chatText, 'text')
    await style(previewText, 'none')
    assert.match(await drag(page, chatText), /对话正文可全选/)
    checks += 2
    await page.screenshot({ path: join(output, `content-${dark ? 'dark' : 'light'}.png`) })

    await go(`session-controls-preview.html?scene=session&sidebar${suffix}`)
    await page.locator('[data-message-id][data-role="user"]').waitFor()
    await drag(page, page.locator('[data-role="user"] .select-text').first())
    await drag(page, page.locator('[data-role="assistant"] .markdown p').first())
    await drag(page, page.locator('.pending-text').first())
    await clear(page)
    const queued = await page.locator('.pending-text').allTextContents()
    const lastRow = page.locator('.pending-item').last()
    const rowBounds = await lastRow.boundingBox()
    await page.locator('.pending-grip').first().dragTo(lastRow, { targetPosition: { x: 30, y: rowBounds.height - 2 } })
    assert.deepEqual(await page.locator('.pending-text').allTextContents(), [...queued].reverse(), '手柄仍可拖动排序')
    await page.locator('.pending-item').last().focus()
    await page.keyboard.press('Alt+ArrowUp')
    assert.deepEqual(await page.locator('.pending-text').allTextContents(), queued, '键盘排序保持可用')
    checks += 2
    await style(page.locator('.sidebar-brand'), 'none')
    await style(page.locator('.sidebar-title span').first(), 'none')
    const weekly = page.locator('[data-context-session="preview-weekly"] a')
    await weekly.click({ modifiers: ['Meta'] })
    assert.equal(await weekly.getAttribute('data-selected'), 'true')
    const login = page.locator('[data-context-session="preview-login"] a')
    await login.click({ modifiers: ['Shift'] })
    assert.equal(await login.getAttribute('data-selected'), 'true')
    assert.equal(await page.evaluate(() => window.getSelection()?.toString()), '')
    checks++
    await page.keyboard.press('Escape')
    await page.keyboard.press('Meta+,')
    const dialog = page.getByRole('dialog')
    await dialog.waitFor()
    await dialog.getByRole('button', { name: '账号', exact: true }).click()
    await drag(page, dialog.locator('dd').first())
    await style(dialog.locator('dt').first(), 'none')
    await drag(page, dialog.locator('dd .select-text').last())
    await dialog.getByRole('button', { name: '外观', exact: true }).click()
    await style(dialog.getByRole('heading', { name: '主题', exact: true }), 'none')
    await style(dialog.locator('label').first(), 'none')
    await page.screenshot({ path: join(output, `settings-${dark ? 'dark' : 'light'}.png`) })

    await go(`billing-preview.html?fixture${suffix}`)
    const billing = page.getByRole('dialog')
    const row = billing.locator('tbody tr').first()
    await row.waitFor()
    await style(billing.locator('th').first(), 'none')
    await drag(page, row.locator('td').nth(1))
    assert.equal(await row.locator('button').getAttribute('aria-expanded'), 'false', '复制账单行不误展开')
    await clear(page)
    await row.locator('button').click()
    await drag(page, billing.locator('dd').first())
    const second = billing.locator('tbody tr').nth(2)
    await second.locator('button').click()
    await drag(page, billing.locator('dd .font-mono').first())
    await style(billing.locator('dd button').first(), 'none')
    await page.screenshot({ path: join(output, `billing-${dark ? 'dark' : 'light'}.png`) })

    await go(`text-whiteboard-preview.html?layout&collapsed${suffix}`)
    await page.evaluate(dark => document.documentElement.classList.toggle('dark', dark), dark)
    const firstNode = page.locator('[data-canvas-node="shot-01"]')
    const secondNode = page.locator('[data-canvas-node="shot-02"]')
    await firstNode.click({ position: { x: 50, y: 70 } })
    assert.match(await firstNode.getAttribute('class'), /is-selected/, '画布对象单选不受文字禁选影响')
    await secondNode.click({ position: { x: 50, y: 70 }, modifiers: ['Shift'] })
    assert.match(await firstNode.getAttribute('class'), /is-selected/)
    assert.match(await secondNode.getAttribute('class'), /is-selected/, '画布对象多选保持可用')
    assert.equal(await page.evaluate(() => window.getSelection()?.toString()), '')
    checks += 2
    await page.keyboard.press('Escape')
    await page.locator('.design-canvas-multi-selection').waitFor({ state: 'hidden' })
    await firstNode.dblclick({ position: { x: 50, y: 70 } })
    const editor = page.getByRole('textbox', { name: '白板正文' })
    await style(editor, 'text')
    await drag(page, editor.locator('h2'))
    await editor.focus()
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.insertText('新的白板正文')
    assert.match(await editor.innerText(), /新的白板正文/)
    await style(page.getByRole('button', { name: '标题', exact: true }), 'none')
    checks++
    await page.screenshot({ path: join(output, `whiteboard-${dark ? 'dark' : 'light'}.png`) })
    await context.close()
    console.log(`通过${dark ? '深色' : '浅色'}主题的文字选择、复制与编辑`)
  }
  assert.deepEqual(errors, [], '真实组件无运行错误')
  console.log(`${filesOnly ? '文件引用拖选' : '文字选择'}回归通过：${checks} 项检查；截图：${output}`)
} catch (error) {
  for (const context of browser?.contexts() ?? []) for (const page of context.pages()) {
    await page.screenshot({ path: join(output, 'failure.png') })
    console.error(await page.locator('body').innerText())
  }
  console.error(`验收失败截图：${output}`)
  throw error
} finally {
  await browser?.close()
  await server.close()
}
