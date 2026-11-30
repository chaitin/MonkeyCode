/**
 * [INPUT]: 真实引用输入框、批注、IndexedDB、十语词包与本机 Chromium 或 Electron 22。
 * [OUTPUT]: 验证连续引用、选段与整条来源跳转只闪两次黄色细虚线、结束恢复原色且不铺黄底、混合附件宽栏并排且窄栏换行、输入框所有附件统一为 180px、历史保持 240px、批注固定图和全文预览、队列与视频全部参考附件等宽、首尾帧和参考视频设置、窄栏删除及滚动。
 * [POS]: node apps/web/test/message-quotes.browser.mjs [--electron22]；不连接真实账号，不代替 Win7 真机。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { build, createServer, preview } from 'vite'
import { buildWin7Css } from '../../../scripts/build-win7-css.mjs'
import { electronEnvironment } from '../../desktop/scripts/electron-environment.mjs'
import { DESKTOP_LOCALES } from '@monkeyai/protocol/desktop-locale'
const { chromium, _electron } = createRequire(import.meta.url)('playwright')
const root = fileURLToPath(new URL('..', import.meta.url))
const output = fileURLToPath(new URL('../../../.cache/message-quotes-browser/', import.meta.url))
mkdirSync(output, { recursive: true })
const legacy = process.argv.includes('--electron22')
const config = { root, configFile: join(root, 'vite.config.ts'), logLevel: 'error' }
let server, browser, app, window
const errors = []
const localeCopy = lang => createRequire(import.meta.url)('../src/shared/i18n/locales/' + lang + '.ts').default
async function switchLanguage(page, lang) {
  await page.getByRole('combobox', { name: '预览界面语言' }).selectOption(lang)
  await page.waitForFunction(lang => document.documentElement.lang === lang, lang)
}

async function verifyAnnotationLimits(page, origin) {
  await page.goto(origin + 'test/message-quotes-gaps-preview.html?annotations&scope=annotation-limits')
  const input = page.locator('textarea.composer-input')
  const add = page.getByRole('button', { name: '添加批注截图' })
  const available = page.getByRole('checkbox', { name: '执行设备支持批注' })
  const cards = page.locator('.composer-attachments [data-attachment-kind="annotation"]')
  const original = 'Atlas · 源文 · تعليق'
  await input.fill(original)
  for (let index = 0; index < 8; index++) await add.click()
  const notices = page.locator('[data-sonner-toast] [data-title]')
  for (const { value } of DESKTOP_LOCALES) {
    await switchLanguage(page, value)
    const copy = localeCopy(value).webAnnotation
    const limit = await page.evaluate(({ pattern, lang }) => {
      const caps = { screenshots: 8, items: 32, characters: 16000 }
      const format = new Intl.NumberFormat(lang)
      return pattern.replace(/{{(\w+), number}}/g, (_, key) => format.format(caps[key]))
    }, { pattern: copy.messageLimit, lang: value })
    await add.click()
    await notices.and(page.getByText(limit, { exact: true })).first().waitFor()
    await available.uncheck()
    await input.press('Enter')
    await notices.and(page.getByText(copy.draftUnsupported, { exact: true })).first().waitFor()
    assert.equal(await input.inputValue(), original)
    assert.equal(await cards.count(), 8)
    assert.equal(await page.locator('html').getAttribute('data-attempts'), null)
    await available.check()
  }
  await input.press('Enter')
  await page.waitForFunction(() => document.documentElement.dataset.sending === 'true')
  const sent = await page.evaluate(() => JSON.parse(document.documentElement.dataset.sentQuote))
  assert.equal(sent.text, original)
  assert.deepEqual(sent.annotations, Array.from({ length: 8 }, (_, i) => 'capture-' + (i + 1)))
  await page.evaluate(() => document.dispatchEvent(new Event('quote-test:accept')))
}

async function verifyQuoteStorage(page, origin) {
  await page.addInitScript(() => {
    if (!new URLSearchParams(location.search).has('deny-storage')) return
    const open = IDBFactory.prototype.open
    IDBFactory.prototype.open = function (name, ...options) {
      if (name === 'monkeyai-quote-recovery' && !document.documentElement.dataset.allowStorage) {
        const data = document.documentElement.dataset
        data.denied = String(Number(data.denied ?? 0) + 1)
        throw new DOMException('Storage unavailable', 'QuotaExceededError')
      }
      return open.call(this, name, ...options)
    }
  })
  await page.goto(origin + 'test/message-quotes-gaps-preview.html?files&deny-storage&scope=storage')
  const alert = page.locator('[data-quote-recovery] [role=alert]')
  const input = page.locator('textarea.composer-input')
  await alert.waitFor()
  await page.getByRole('button', { name: '添加测试引用' }).click()
  await input.fill('Keep the draft and both references.')
  const count = () => page.locator('html').getAttribute('data-denied')
  const initial = await count()
  for (const { value } of DESKTOP_LOCALES) {
    await switchLanguage(page, value)
    assert.equal(await alert.innerText(), localeCopy(value).quote.recoveryStorage)
    assert.equal(await count(), initial)
  }
  await input.press('Enter')
  await page.waitForFunction(n => Number(document.documentElement.dataset.denied) > n, Number(initial))
  assert.equal(await input.inputValue(), 'Keep the draft and both references.')
  assert.equal(await page.locator('.composer-attachments .message-quote-files li').count(), 2)
  assert.equal(await page.locator('html').getAttribute('data-attempts'), null)
  await page.evaluate(() => { document.documentElement.dataset.allowStorage = '1' })
  await page.getByRole('button', { name: localeCopy('ar').session.retry, exact: true }).click()
  await alert.waitFor({ state: 'hidden' })
  await input.press('Enter')
  await page.waitForFunction(() => document.documentElement.dataset.sending === 'true')
  assert.equal(await page.locator('html').getAttribute('data-attempts'), '1')
  await page.evaluate(() => document.dispatchEvent(new Event('quote-test:accept')))
}

async function verifyQuoteRecovery(page, origin) {
  const url = origin + 'test/message-quotes-gaps-preview.html?files&scope=locale'
  const file = 'تفاصيل (2).pdf', otherFile = 'Atlas 7.txt'
  const original = 'Please check both files.', newer = '草稿 · مسودة'
  const input = page.locator('textarea.composer-input')
  const backup = page.locator('[data-quote-recovery-entry]')
  const draft = page.locator('.composer-attachments')
  const attempts = () => page.evaluate(() => Number(document.documentElement.dataset.attempts ?? 0))
  const respond = result => page.evaluate(result => document.dispatchEvent(new Event('quote-test:' + result)), result)
  await page.goto(url)
  await page.getByRole('button', { name: '添加测试引用' }).click()
  await input.fill(original)
  await input.press('Enter')
  await page.waitForFunction(() => document.documentElement.dataset.sending === 'true')
  await input.fill(newer)
  await respond('fail')
  await backup.waitFor()
  await backup.getByRole('button', { name: '恢复到草稿' }).click()
  const error = page.locator('[data-quote-recovery] [role=alert]')
  const messages = new Set()
  for (const { value } of DESKTOP_LOCALES) {
    await switchLanguage(page, value)
    const copy = localeCopy(value).quote
    await backup.getByRole('button', { name: copy.recoveryRestore, exact: true }).waitFor()
    assert.equal(await error.innerText(), copy.recoveryDraftExists)
    messages.add(await error.innerText())
    assert.equal(await input.inputValue(), newer)
    assert.deepEqual(await backup.locator('.message-quote-files span').evaluateAll(nodes =>
      nodes.map(n => [n.textContent, getComputedStyle(n).direction])), [[otherFile, 'ltr'], [file, 'rtl']])
    assert.ok((await backup.innerText()).includes(original))
    assert.equal(await attempts(), 1)
  }
  assert.equal(messages.size, DESKTOP_LOCALES.length)
  // --- 重新打开同一会话：从 IndexedDB 取回原备份，再单独操作草稿和备份。 ---
  await page.reload()
  await input.fill('')
  await backup.getByRole('button', { name: '恢复到草稿' }).click()
  assert.equal(await input.inputValue(), original)
  await switchLanguage(page, 'ar')
  const removeReference = draft.getByRole('button', { name: 'إزالة «\u2068' + file + '\u2069» من هذا الاقتباس' })
  await removeReference.click()
  assert.deepEqual(await draft.locator('.message-quote-files span').allTextContents(), [otherFile])
  assert.deepEqual(await backup.locator('.message-quote-files span').allTextContents(), [otherFile, file])
  await backup.getByRole('button', { name: 'حذف النسخة المحلية' }).click()
  await backup.waitFor({ state: 'detached' })
  assert.equal(await input.inputValue(), original)
  assert.equal(await attempts(), 0)
  await input.press('Enter')
  await page.waitForFunction(() => document.documentElement.dataset.sending === 'true')
  const sent = await page.evaluate(() => JSON.parse(document.documentElement.dataset.sentQuote))
  assert.equal(sent.text, original)
  assert.deepEqual(sent.quote.attachments, [{ name: otherFile, index: 0 }])
  await respond('accept')
  // --- 文件内容已变：选择只更新草稿，再次发送才提交所选版本。 ---
  for (const current of [true, false]) {
    await page.goto(url + '&changed&case=' + current)
    await page.getByRole('button', { name: '添加测试引用' }).click()
    await input.fill(original)
    await input.press('Enter')
    const review = page.getByRole('alert').filter({ has: page.getByRole('button') })
    await review.waitFor()
    await switchLanguage(page, 'ja-JP')
    assert.ok((await review.innerText()).includes('「' + file + '」の内容が変わっています'))
    await review.getByRole('button', { name: current ? '今回は現在のバージョンを使う' : 'この引用の添付ファイルを外す' }).click()
    assert.equal(await attempts(), 0)
    await input.press('Enter')
    await page.waitForFunction(() => document.documentElement.dataset.sending === 'true')
    const payload = await page.evaluate(() => JSON.parse(document.documentElement.dataset.sentQuote))
    assert.equal(payload.text, original)
    assert.equal(payload.quote.messageId, 'source')
    assert.deepEqual(payload.quote.attachments, current ? [{ name: otherFile, index: 0 }, { name: file, index: 1, acceptedSha256: 'a'.repeat(64) }] : undefined)
    await respond('accept')
  }
}
try {
  if (legacy) {
    const temporary = mkdtempSync(join(tmpdir(), 'monkeyai-multi-quotes-')), outDir = join(temporary, 'dist-win7')
    const pages = ['test/message-quotes-preview.html', 'test/message-quotes-gaps-preview.html']
    await build({ ...config, mode: 'win7', build: { outDir, cssCodeSplit: false, reportCompressedSize: false, rollupOptions: { input: pages.map(path => join(root, path)) } } })
    await buildWin7Css(outDir, { reportFile: join(temporary, 'win7-css.json'), pages })
    server = await preview({ ...config, build: { outDir }, preview: { host: '127.0.0.1', port: 0 } })
    const main = join(temporary, 'electron22.cjs')
    writeFileSync(main, [
      "const { app, BrowserWindow } = require('electron');",
      "app.setPath('userData', " + JSON.stringify(join(temporary, 'profile')) + ");",
      "app.whenReady().then(() => { app.dock?.hide(); new BrowserWindow({ show: false, width: 1080, height: 900, useContentSize: true, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } }).loadURL('about:blank'); });",
    ].join('\n'))
    const load = createRequire(new URL('../../desktop-win7/package.json', import.meta.url))
    app = await _electron.launch({ executablePath: load('electron'), args: [main], env: electronEnvironment(), timeout: 30000 })
    window = await app.firstWindow()
    window.on('pageerror', error => errors.push(error.message))
    const versions = await app.evaluate(() => ({ electron: process.versions.electron, chrome: process.versions.chrome }))
    assert.match(versions.electron, /^22\./)
    console.log(JSON.stringify(versions))
  } else {
    server = await createServer({ ...config, server: { host: '127.0.0.1', port: 0, watch: null } })
    await server.listen()
    const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
    assert.ok(executablePath, '需要本机 Chromium')
    browser = await chromium.launch({ executablePath, headless: true })
  }
  const recoveryPage = app ? window : await browser.newPage()
  await verifyQuoteRecovery(recoveryPage, server.resolvedUrls.local[0])
  await verifyQuoteStorage(recoveryPage, server.resolvedUrls.local[0])
  await verifyAnnotationLimits(recoveryPage, server.resolvedUrls.local[0])
  console.log((legacy ? 'Electron 22' : 'Chromium') + ' 十语引用备份、存储恢复、附件版本与批注发送验证通过')
  if (!app) await recoveryPage.close()
  for (const dark of [false, true]) for (const width of [1080, 390]) {
    const page = app ? window : await browser.newPage({ viewport: { width, height: 900 } })
    if (app) await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setContentSize(width, 900), width)
    else page.on('pageerror', error => errors.push(error.message))
    page.setDefaultTimeout(15000)
    await page.goto(server.resolvedUrls.local[0] + 'test/message-quotes-preview.html' + (dark ? '?dark' : ''))
    const first = page.locator('[data-message-id="source-a"]')
    const second = page.locator('[data-message-id="source-b"]')
    const input = page.locator('textarea.composer-input')
    await first.hover()
    await first.getByRole('button', { name: '引用消息', exact: true }).click()
    const draft = page.locator('.composer-attachments'), chips = draft.locator('.message-quote-chip')
    await draft.waitFor()
    assert.equal(await input.evaluate(node => document.activeElement === node), true)
    assert.equal(await page.locator('.composer-send').isDisabled(), true)
    await input.fill('请解释，不执行原话')
    await second.hover()
    await second.getByRole('button', { name: '引用消息', exact: true }).click()
    assert.equal(await chips.count(), 2)
    assert.equal(await page.getByRole('alertdialog').count(), 0, '追加不再要求替换')
    await second.hover()
    await second.getByRole('button', { name: '引用消息', exact: true }).click()
    assert.equal(await chips.count(), 2, '重复快照不重复添加')
    await chips.first().getByRole('button', { name: '移除引用', exact: true }).click()
    assert.equal(await chips.count(), 1)
    assert.match(await draft.textContent(), /第二条正文/)
    assert.equal(await input.inputValue(), '请解释，不执行原话')
    await chips.first().locator('.message-quote-chip-trigger').hover()
    await page.locator('.message-quote-full-text').waitFor()
    assert.match(await page.locator('.message-quote-full-text').textContent(), /第二条正文只作为引用快照/)
    await input.click()
    await first.locator('strong').scrollIntoViewIfNeeded()
    await first.locator('strong').evaluate(async node => {
      node.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, buttons: 1 }))
      const range = document.createRange()
      range.selectNodeContents(node)
      const selection = window.getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
      document.dispatchEvent(new Event('selectionchange'))
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    })
    assert.equal(await page.locator('.message-quote-selection').count(), 0)
    await first.locator('strong').evaluate(node => node.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 })))
    await page.getByRole('button', { name: '添加到对话', exact: true }).click()
    assert.equal(await chips.count(), 2)
    assert.match(await draft.textContent(), /选段目标/)
    const shortWidth = await chips.last().evaluate(node => node.getBoundingClientRect().width)
    assert.equal(shortWidth, 180, '短引用也必须与其他输入框附件等宽')
    const geometry = await draft.evaluate(node => {
      const card = node.getBoundingClientRect(), field = document.querySelector('textarea.composer-input').getBoundingClientRect()
      return { cardBottom: card.bottom, fieldTop: field.top, right: card.right, width: innerWidth }
    })
    assert.ok(geometry.cardBottom <= geometry.fieldTop + 1, JSON.stringify(geometry))
    assert.ok(geometry.right <= geometry.width, JSON.stringify(geometry))
    await page.screenshot({ path: join(output, (legacy ? 'electron22-' : 'chromium-') + (dark ? 'dark-' : 'light-') + width + '.png') })
    await page.locator('.composer-send').click()
    await page.waitForFunction(() => Boolean(document.documentElement.dataset.sent))
    const sent = await page.evaluate(() => JSON.parse(document.documentElement.dataset.sent))
    assert.equal(sent.quote, undefined)
    assert.equal(sent.quotes.length, 2)
    assert.equal(sent.quotes[0].messageId, 'source-b')
    assert.equal(sent.quotes[1].text, '选段目标')
    assert.ok(sent.quotes[1].selection.end > sent.quotes[1].selection.start)
    assert.equal(sent.text, '请解释，不执行原话')
    const cards = page.locator('[data-message-id="sent"] .message-quote-chip')
    assert.equal(await cards.count(), 2)
    for (const index of [0, 1]) {
      await page.locator('.chat-scroll').evaluate(node => { node.scrollTop = node.scrollHeight })
      await page.waitForFunction(() => { const node = document.querySelector('.chat-scroll'); return node.scrollHeight - node.clientHeight - node.scrollTop < 2 })
      await cards.nth(index).locator('.message-quote-chip-trigger').click()
      await page.locator('.message-quote-hover[data-open]').getByRole('button', { name: '跳转原文', exact: true }).click()
      const sourceId = index === 0 ? 'source-b' : 'source-a'
      await page.waitForFunction(messageId => {
        const row = [...document.querySelectorAll('[data-message-id]')].find(node => node.dataset.messageId === messageId)
        if (!row?.hasAttribute('data-search-match')) return false
        const highlight = CSS.highlights.get('message-quote-navigation')
        const range = highlight?.values().next().value
        const bounds = range ? range.getBoundingClientRect() : row.getBoundingClientRect()
        const viewport = document.querySelector('.chat-scroll').getBoundingClientRect()
        return bounds.top >= viewport.top && bounds.top < viewport.bottom
      }, sourceId)
      assert.equal(await page.locator('.message-quote-return').count(), 0)
      assert.equal(await page.locator('[data-message-id="' + sourceId + '"]').evaluate(node => getComputedStyle(node).outlineStyle), 'none')
      await page.waitForFunction(text => [...(CSS.highlights.get('message-quote-navigation') ?? [])].map(range => range.toString()).join('') === text, index === 0 ? '第二条正文只作为引用快照，不附带文件。' : '选段目标')
      const flash = await page.evaluate(async sourceId => {
        const row = document.querySelector('[data-message-id="' + sourceId + '"]')
        const states = []
        let style, targets = []
        for (let frame = 0; row.hasAttribute('data-quote-navigation-start') && frame < 180; frame++) {
          const ranges = [...(CSS.highlights.get('message-quote-navigation') ?? [])]
          const visible = ranges.length > 0
          if (visible) targets = ranges
          if (states.at(-1) !== visible) states.push(visible)
          if (visible && !style) {
            const node = ranges[0].startContainer.parentElement
            const highlight = getComputedStyle(node, '::highlight(message-quote-navigation)')
            const base = getComputedStyle(node)
            style = { background: highlight.backgroundColor, line: highlight.textDecorationLine, kind: highlight.textDecorationStyle, thickness: highlight.textDecorationThickness, lineColor: highlight.textDecorationColor, color: highlight.color, baseColor: base.color }
          }
          const permanent = [...(CSS.highlights.get('message-quotes') ?? [])]
          if (!visible && permanent.some(range => targets.some(target => range.startContainer === target.startContainer && range.startOffset < target.endOffset && target.startOffset < range.endOffset))) throw new Error('常驻划线不能盖住熄灭间隔')
          await new Promise(resolve => requestAnimationFrame(resolve))
        }
        return { states, style, ended: !row.hasAttribute('data-quote-navigation-start') }
      }, sourceId)
      assert.deepEqual(flash.states, [true, false, true, false], '只有对应虚线闪烁两次')
      assert.equal(flash.style.background, 'rgba(0, 0, 0, 0)', '引用跳转不铺黄底')
      assert.equal(flash.style.line, 'underline')
      assert.equal(flash.style.kind, 'dotted')
      assert.equal(flash.style.lineColor, 'rgb(251, 188, 4)', '只让闪烁虚线变黄')
      assert.equal(flash.style.thickness, '1px')
      assert.equal(flash.style.color, flash.style.baseColor, '不改变用户气泡或助手正文的字色')
      assert.equal(flash.ended, true, '闪烁结束后清理目标范围')
      await page.waitForFunction(({ sourceId, text }) => {
        const row = document.querySelector('[data-message-id="' + sourceId + '"]')
        return [...(CSS.highlights.get('message-quotes') ?? [])].filter(range => row.contains(range.startContainer)).map(range => range.toString()).join('').includes(text)
      }, { sourceId, text: index === 0 ? '第二条正文' : '选段目标' })
      const restoredColor = await page.evaluate(sourceId => {
        const row = document.querySelector('[data-message-id="' + sourceId + '"]')
        const range = [...CSS.highlights.get('message-quotes')].find(range => row.contains(range.startContainer))
        const node = range.startContainer.parentElement
        return { line: getComputedStyle(node, '::highlight(message-quotes)').textDecorationColor, text: getComputedStyle(node).color }
      }, sourceId)
      assert.equal(restoredColor.line, restoredColor.text, '闪完虚线恢复原来的正文色')
    }
    for (let index = 0; index < 10; index++) {
      const row = page.locator('[data-message-id="later-' + index + '"]')
      await row.hover()
      await row.getByRole('button', { name: '引用消息', exact: true }).click()
    }
    assert.equal(await chips.count(), 10)
    const scroll = await draft.evaluate(node => {
      node.scrollTop = node.scrollHeight
      return { height: node.getBoundingClientRect().height, overflow: node.scrollHeight > node.clientHeight, top: node.scrollTop }
    })
    assert.ok(scroll.height <= 107 && scroll.overflow && scroll.top > 0, JSON.stringify(scroll))
    await input.fill('输入与滚动正常')
    assert.equal(await input.inputValue(), '输入与滚动正常')
    console.log((legacy ? 'Electron 22' : 'Chromium') + ' 多段引用验收通过：' + (dark ? '深色' : '浅色') + ' ' + width + 'px')
    await page.goto(server.resolvedUrls.local[0] + 'test/message-quotes-preview.html?mixed' + (dark ? '&dark' : ''))
    const mixedAttachments = page.locator('.composer-attachments')
    await page.waitForFunction(() => document.querySelectorAll('.composer-attachments .attachment-card').length === 7)
    const mixedImage = mixedAttachments.locator('.attachment-image')
    await mixedImage.scrollIntoViewIfNeeded()
    await page.waitForFunction(() => document.querySelector('.composer-attachments .attachment-image')?.getAttribute('data-state') === 'ready')
    const sizes = await page.locator('.composer-attachments, .message-attachments').evaluateAll(grids => grids.map(grid => ({
      composer: grid.classList.contains('composer-attachments'), width: grid.clientWidth, scrollWidth: grid.scrollWidth,
      cards: [...grid.querySelectorAll('.attachment-card')].map(card => {
        const rect = card.getBoundingClientRect(), style = getComputedStyle(card)
        const label = card.querySelector('.attachment-card-title')
        return { kind: card.dataset.attachmentKind, left: rect.left, top: rect.top, width: rect.width, height: rect.height, border: style.borderTopWidth,
          ellipsis: label && getComputedStyle(label).textOverflow, clipped: label && label.scrollWidth > label.clientWidth }
      }),
    })))
    for (const grid of sizes) {
      assert.ok(grid.scrollWidth <= grid.width + 1, JSON.stringify(grid))
      if (grid.composer && grid.width >= 366) assert.ok(grid.cards.some((card,index) => index > 0 && Math.abs(card.top-grid.cards[index-1].top) < 1 && card.left > grid.cards[index-1].left), '宽输入框内附件应并排：'+JSON.stringify(grid))
      const fileWidth = grid.cards.find(card => card.kind !== 'quote')?.width
      const expectedWidth = Math.min(grid.composer ? 180 : 240, grid.width)
      for (const card of grid.cards) {
        assert.ok(Math.abs(card.height - 28) < 1, JSON.stringify(card))
        assert.equal(card.border, '0px')
        assert.equal(card.ellipsis, 'ellipsis')
        if (card.kind === 'quote') {
          assert.ok(Math.abs(card.width - expectedWidth) < 1, '引用必须复用所在区域的统一附件宽度：' + JSON.stringify(grid))
          assert.ok(Math.abs(card.width - fileWidth) < 1, '引用不能单独收窄：' + JSON.stringify(grid))
          assert.equal(card.clipped, true, '长引用摘要应截断，完整文字留在浮层中')
        } else {
          assert.ok(Math.abs(card.width - fileWidth) < 1, JSON.stringify(grid))
          assert.ok(Math.abs(card.width - expectedWidth) < 1, '附件必须保持统一宽度，不能铺满输入区：' + JSON.stringify(card))
        }
      }
    }
    const annotation = mixedAttachments.locator('[data-attachment-kind="annotation"]')
    await annotation.locator('img').waitFor()
    const fixedImage = await annotation.locator('img').getAttribute('src')
    const annotationSize = await mixedAttachments.evaluate(node => {
      node.closest('.conversation-composer').style.width = '220px'
      const card = node.querySelector('[data-attachment-kind="annotation"]'), bounds = card.getBoundingClientRect()
      const content = card.querySelector('.attachment-card-content'), preview = card.querySelector('.attachment-card-preview').getBoundingClientRect()
      const remove = card.querySelector('.attachment-card-action').getBoundingClientRect()
      return { height: bounds.height, width: bounds.width, fileWidth: node.querySelector('[data-attachment-kind="file"]').getBoundingClientRect().width,
        previewWidth: preview.width, previewHeight: preview.height, overflow: content.scrollWidth > content.clientWidth,
        removeWidth: remove.width, removeVisible: remove.left >= bounds.left && remove.right <= bounds.right && remove.height === 20 }
    })
    assert.equal(annotationSize.height, 28, JSON.stringify(annotationSize))
    assert.equal(annotationSize.width, annotationSize.fileWidth, JSON.stringify(annotationSize))
    assert.equal(annotationSize.previewWidth, 18)
    assert.equal(annotationSize.previewHeight, 18)
    assert.equal(annotationSize.overflow, false)
    assert.equal(annotationSize.removeWidth, 20)
    assert.equal(annotationSize.removeVisible, true)
    await mixedAttachments.evaluate(node => node.closest('.conversation-composer').style.removeProperty('width'))
    await annotation.locator('.browser-annotation-chip').click()
    const annotationDialog = page.getByRole('dialog')
    await annotationDialog.waitFor()
    assert.equal(await annotationDialog.locator('.browser-annotation-preview-image img').getAttribute('src'), fixedImage, '预览必须沿用附件的固定截图')
    assert.equal(await annotationDialog.locator('.browser-annotation-comments li').count(), 2)
    assert.equal(await annotationDialog.locator('.browser-annotation-comment-text').first().innerText(), '把按钮改成深蓝色。\n保留圆角。')
    await annotationDialog.getByRole('button', { name: '修改批注 2', exact: true }).click()
    await annotationDialog.waitFor({ state: 'hidden' })
    assert.deepEqual(await page.evaluate(() => JSON.parse(document.documentElement.dataset.editedAnnotation)), {
      target: { accountId: 'quote-preview', sessionId: 's', tabId: 'preview-page' }, id: 'preview-annotation', itemId: 'title',
    })
    await mixedImage.click()
    await page.getByRole('dialog').waitFor()
    await page.keyboard.press('Escape')
    await page.getByRole('dialog').waitFor({ state: 'hidden' })
    const historyAnnotation = page.locator('[data-message-id="preview-attachments"] [data-attachment-kind="annotation"]')
    await historyAnnotation.locator('.browser-annotation-chip').click()
    await page.getByRole('dialog').waitFor()
    assert.equal(await page.getByRole('dialog').getByRole('button', { name: /^(修改批注|编辑截图标记|删除批注) \d+$/ }).count(), 0, '历史批注仍只读')
    await page.keyboard.press('Escape')
    await page.getByRole('dialog').waitFor({ state: 'hidden' })
    await annotation.scrollIntoViewIfNeeded()
    await page.screenshot({ path: join(output, (legacy ? 'electron22-' : 'chromium-') + 'mixed-' + (dark ? 'dark-' : 'light-') + width + '.png') })
    const originalSize = await mixedAttachments.evaluate(node => ({
      card: node.querySelector('.attachment-card').getBoundingClientRect().width,
      available: node.clientWidth,
    }))
    await annotation.locator('.attachment-card-action').click()
    assert.equal(await mixedAttachments.locator('[data-attachment-kind="annotation"]').count(), 0)
    assert.equal(await mixedAttachments.locator('.attachment-card').count(), 6, '只移除批注，不动其他附件')
    await mixedAttachments.locator('[data-attachment-kind="canvas"] .attachment-card-action').first().click()
    assert.equal(await mixedAttachments.locator('[data-attachment-kind="canvas"]').count(), 1)
    assert.equal(await mixedAttachments.locator('.message-quote-chip').count(), 1)
    assert.equal(await input.inputValue(), '请统一调整这些附件')
    for (let index = 0; index < 4; index++) {
      await mixedAttachments.locator('.composer-file .attachment-card-action').first().click()
    }
    assert.equal(await mixedAttachments.locator('.attachment-card').count(), 1)
    const singleWidth = await mixedAttachments.locator('.attachment-card').evaluate(node => node.getBoundingClientRect().width)
    const availableChange = await mixedAttachments.evaluate(node => node.clientWidth) - originalSize.available
    assert.ok(Math.abs(singleWidth - originalSize.card) <= Math.abs(availableChange) + 1, '最后一项不拉伸填满整行，仅允许滚动条消失后恢复的宽度')
    const narrow = await mixedAttachments.evaluate(node => {
      node.closest('.conversation-composer').style.width = '220px'
      const card = node.querySelector('.message-quote-chip'), label = card.querySelector('.attachment-card-title')
      const bounds = card.getBoundingClientRect(), remove = card.querySelector('.attachment-card-action').getBoundingClientRect()
      return { width: bounds.width, available: node.clientWidth, clipped: label.scrollWidth > label.clientWidth,
        removeVisible: remove.left >= bounds.left && remove.right <= bounds.right && remove.width > 0 }
    })
    assert.ok(narrow.available < 180 && Math.abs(narrow.width - narrow.available) < 1, JSON.stringify(narrow))
    assert.equal(narrow.clipped, true)
    assert.equal(narrow.removeVisible, true, '窄栏不能挤掉移除按钮')
    await mixedAttachments.evaluate(node => node.closest('.conversation-composer').style.removeProperty('width'))
    console.log((legacy ? 'Electron 22' : 'Chromium') + ' 混合附件验收通过：' + (dark ? '深色' : '浅色') + ' ' + width + 'px')
    await page.goto(server.resolvedUrls.local[0] + 'test/message-quotes-preview.html?annotation-only' + (dark ? '&dark' : ''))
    await page.waitForFunction(() => document.querySelectorAll('.composer-attachments .attachment-card').length === 1)
    const singleAnnotation = page.locator('.composer-attachments .attachment-card')
    const singleSize = await singleAnnotation.evaluate(node => {
      const bounds = node.getBoundingClientRect()
      return { width: bounds.width, height: bounds.height, available: node.parentElement.clientWidth }
    })
    assert.ok(Math.abs(singleSize.width - Math.min(180, singleSize.available)) < 1, '单个批注附件也不能拉伸：' + JSON.stringify(singleSize))
    assert.equal(singleSize.height, 28)
    await singleAnnotation.scrollIntoViewIfNeeded()
    await page.screenshot({ path: join(output, (legacy ? 'electron22-' : 'chromium-') + 'single-annotation-' + (dark ? 'dark-' : 'light-') + width + '.png') })
    await page.goto(server.resolvedUrls.local[0] + 'test/message-quotes-preview.html?input-attachments' + (dark ? '&dark' : ''))
    const checkInputAttachments = async (grid, count) => {
      await grid.locator('.attachment-card').last().waitFor()
      assert.equal(await grid.locator('.attachment-card').count(), count)
      const sizes = await grid.evaluate(node => {
        const style = getComputedStyle(node), available = node.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
        return [...node.querySelectorAll('.attachment-card')].map(card => {
          const bounds = card.getBoundingClientRect(), preview = card.querySelector('.attachment-card-preview').getBoundingClientRect()
          const action = card.querySelector('.attachment-card-action')?.getBoundingClientRect()
          return { width: bounds.width, height: bounds.height, available, previewWidth: preview.width, previewHeight: preview.height,
            actionVisible: !action || action.left >= bounds.left && action.right <= bounds.right }
        })
      })
      for (const size of sizes) {
        assert.ok(Math.abs(size.width - Math.min(180, size.available)) < 1, JSON.stringify(size))
        assert.equal(size.height, 28, JSON.stringify(size))
        assert.equal(size.previewWidth, 18, JSON.stringify(size))
        assert.equal(size.previewHeight, 18, JSON.stringify(size))
        assert.equal(size.actionVisible, true, JSON.stringify(size))
      }
    }
    const queue = page.locator('[data-composer="queue"]')
    const queueFiles = queue.locator('.pending-files')
    await checkInputAttachments(queueFiles, 5)
    await queueFiles.locator('.browser-annotation-chip').click()
    await page.getByRole('dialog').waitFor()
    assert.equal(await page.getByRole('dialog').getByRole('button', { name: /^(修改批注|编辑截图标记|删除批注) \d+$/ }).count(), 0, '排队批注保留只读预览')
    await page.keyboard.press('Escape')
    await page.getByRole('dialog').waitFor({ state: 'hidden' })
    await queue.hover()
    await queue.getByRole('button', { name: '编辑', exact: true }).click()
    assert.equal(await page.evaluate(() => document.documentElement.dataset.queueEdited), 'true')
    const video = page.locator('[data-composer="video"]')
    await video.locator('.design-video-settings-trigger').click()
    await video.getByRole('tab', { name: '全能参考', exact: true }).click()
    await video.locator('.design-video-settings-trigger').click()
    for (const name of ['分镜脚本', '产品参考图', '配音参考', '动作参考']) {
      await video.getByRole('button', { name: '添加参考素材', exact: true }).click()
      await page.getByRole('option', { name, exact: true }).click()
    }
    const videoFiles = video.locator('.composer-attachments')
    await checkInputAttachments(videoFiles, 4)
    await video.getByRole('button', { name: '配置参考视频 动作参考', exact: true }).click()
    const referenceStart = page.getByRole('spinbutton', { name: '参考起点 动作参考', exact: true })
    await referenceStart.fill('0')
    assert.equal(await referenceStart.inputValue(), '0')
    await page.keyboard.press('Escape')
    await video.getByRole('button', { name: '移除参考音频 配音参考', exact: true }).click()
    await checkInputAttachments(videoFiles, 3)
    for (const [grid, count] of [[queueFiles, 5], [videoFiles, 3]]) {
      await grid.evaluate(node => { node.style.width = '140px' })
      await checkInputAttachments(grid, count)
      await grid.evaluate(node => node.style.removeProperty('width'))
    }
    await page.screenshot({ path: join(output, (legacy ? 'electron22-' : 'chromium-') + 'input-attachments-' + (dark ? 'dark-' : 'light-') + width + '.png'), fullPage: true })
    await video.locator('.design-video-settings-trigger').click()
    await video.getByRole('tab', { name: '首尾帧', exact: true }).click()
    await video.locator('.design-video-settings-trigger').click()
    await video.getByRole('button', { name: '配置首帧', exact: true }).click()
    await page.getByRole('option', { name: '产品参考图', exact: true }).click()
    await checkInputAttachments(videoFiles, 3)
    console.log((legacy ? 'Electron 22' : 'Chromium') + ' 队列与视频附件验收通过：' + (dark ? '深色' : '浅色') + ' ' + width + 'px')
    if (!app) await page.close()
  }
  assert.deepEqual(errors, [])
  console.log('截图目录：' + output)
} finally {
  await app?.close()
  await browser?.close()
  if (server?.close) await server.close()
  else if (server) await new Promise(resolve => server.httpServer.close(resolve))
}
