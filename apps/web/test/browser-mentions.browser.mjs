import assert from 'node:assert/strict'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { listenViteServer } from './helpers/vite-server.mjs'

const root = fileURLToPath(new URL('..', import.meta.url)), cacheDir = mkdtempSync(join(tmpdir(), 'browser-mentions-ui-'))
const server = await listenViteServer({ root, configFile: join(root, 'vite.config.ts'), cacheDir, logLevel: 'error' })
let browser
try {
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  browser = await chromium.launch({ executablePath, headless: true })
  const page = await browser.newPage(), url = 'http://127.0.0.1:' + server.port
  await page.route('**/*', route => route.request().url().startsWith(url) ? route.continue() : route.abort())
  await page.goto(url + '/test/session-controls-preview.html?scene=session&idle&recall&background')
  const input = page.locator('textarea.composer-input'); await input.waitFor()
  await page.evaluate(async () => {
    const { installPreviewCapability } = await import('/test/helpers/preview-runtime.ts')
    const tabs = ['Chrome', '内置浏览器'].map((browser, i) => ({ browser, builtin: !!i, title: '订单后台', site: 'orders.test', kind: 'tab', reference: 'tab_' + String(i).repeat(22) }))
    window.mentionTabs = tabs
    installPreviewCapability('monkeyai_browser_ui', name => name === 'browser_mentions' ? window.mentionTabs : {})
  })
  await input.fill('@订单'); const option = page.getByRole('option').filter({ hasText: '订单后台' })
  await option.filter({ hasText: 'Chrome' }).click()
  await input.press('End'); await input.pressSequentially('@'); await page.keyboard.insertText('订单'); await option.filter({ hasText: '内置浏览器' }).waitFor()
  await input.press('ArrowDown'); await input.press('Enter'); await page.keyboard.insertText('对比订单数量')
  const expected = '【订单后台 · Chrome】 【订单后台 · 内置浏览器】 对比订单数量'
  assert.equal(await input.inputValue(), expected)
  await page.evaluate(() => { window.savedTabs = window.mentionTabs; window.mentionTabs = window.savedTabs.slice(1) })
  await input.press('Enter'); await page.getByText(/Chrome.*请重新选择/).first().waitFor(); assert.equal(await input.inputValue(), expected)
  await page.evaluate(() => { window.mentionTabs = window.savedTabs })
  await input.press('Enter'); await page.locator('[data-role="user"]').filter({ hasText: expected }).last().waitFor()
  assert.equal(await input.inputValue(), '')
  await page.evaluate(() => {
    window.mentionTabs = ['123', '456'].map((id, i) => ({ ...window.savedTabs[0], title: '订单详情', detail: 'orders.test/orders/' + id, reference: 'tab_' + String(i).repeat(22) }))
  })
  await input.fill('@订单详情')
  const twins = page.getByRole('option').filter({ hasText: '订单详情' })
  await twins.filter({ hasText: '/orders/123' }).waitFor()
  assert.ok((await twins.filter({ hasText: '/orders/456' }).getAttribute('title')).includes('orders.test/orders/456'))
  await input.fill('@456'); await twins.filter({ hasText: '/orders/456' }).click()
  assert.equal(await input.inputValue(), '【订单详情 · Chrome · orders.test/orders/456】 ')
  // 只使用内存 DataTransfer 模拟系统交接；不读写使用者的系统剪贴板。
  const tag = (await input.inputValue()).trim()
  const transfer = async (action, plainOnly = false) => input.evaluate((el, { action, plainOnly }) => {
    const data = action === 'paste' && !plainOnly ? window.testClip : new DataTransfer()
    if (action === 'paste' && plainOnly) data.setData('text/plain', window.testClip.getData('text/plain'))
    const native = el.dispatchEvent(new ClipboardEvent(action, { bubbles: true, cancelable: true, clipboardData: data }))
    if (action !== 'paste') {
      if (native) {
        data.setData('text/plain', el.value.slice(el.selectionStart, el.selectionEnd))
        if (action === 'cut') document.execCommand('delete')
      }
      window.testClip = data
    } else if (native) document.execCommand('insertText', false, data.getData('text/plain'))
    return data.getData('text/plain')
  }, { action, plainOnly })
  const selectTag = () => input.evaluate((el, tag) => { const at = el.value.indexOf(tag); el.setSelectionRange(at, at + tag.length) }, tag)
  await selectTag()
  assert.equal(await transfer('copy'), tag.slice(1, -1))
  await selectTag(); assert.equal(await transfer('cut'), tag.slice(1, -1))
  assert.equal(await input.inputValue(), ' ')
  await input.press('End'); await page.keyboard.insertText('补写说明')
  const history = command => input.evaluate((el, command) => el.ownerDocument.execCommand(command), command)
  await history('undo'); assert.equal(await input.inputValue(), ' ')
  await history('undo'); assert.equal(await input.inputValue(), tag + ' ')
  // 留着同名的另一页，只有原来的 456 已失效。不能只恢复可见文字，更不能改选 123。
  await page.evaluate(() => { window.orderTabs = window.mentionTabs; window.mentionTabs = window.orderTabs.slice(0, 1) })
  await input.press('Enter'); await page.getByText(new RegExp('orders/456.*请重新选择')).first().waitFor({ timeout: 5000 })
  assert.equal(await input.inputValue(), tag + ' ')
  await page.evaluate(() => { window.mentionTabs = window.orderTabs })
  await history('redo'); assert.equal(await input.inputValue(), ' ')
  await history('redo'); assert.equal(await input.inputValue(), ' 补写说明')
  await history('undo'); assert.equal(await input.inputValue(), ' ')
  await input.press('End'); await page.keyboard.insertText('核对 '); await transfer('paste')
  assert.equal((await input.inputValue()).trim(), '核对 ' + tag)
  await input.evaluate(el => el.ownerDocument.execCommand('undo'))
  assert.equal((await input.inputValue()).includes(tag), false)
  await input.evaluate(el => el.ownerDocument.execCommand('redo'))
  assert.ok((await input.inputValue()).includes(tag))
  await page.evaluate(() => { window.mentionTabs = [] })
  await input.press('Enter'); await page.getByText(new RegExp('orders/456.*请重新选择')).first().waitFor({ timeout: 5000 })
  assert.equal((await input.inputValue()).trim(), '核对 ' + tag)
  // 剥离本输入框的剪贴格式，或手写外观完全相同的标签，都不按名称认领。
  await input.fill('纯文本 '); await transfer('paste', true)
  assert.equal(await input.inputValue(), '纯文本 ' + tag.slice(1, -1))
  await page.keyboard.insertText(' ' + tag); await input.press('Enter')
  await page.locator('[data-role="user"]').filter({ hasText: '纯文本 ' + tag.slice(1, -1) + ' ' + tag }).last().waitFor()
  console.log('通过：引用剪切、粘贴及撤销重做后仍校验同一页面；普通粘贴和手输同名文本不会被当作页面。')
  console.log('通过：同名页按来源显示、键盘和鼠标混选、发送前失效保留草稿、重新可用后送达。')
} finally { await browser?.close(); await server.close() }
