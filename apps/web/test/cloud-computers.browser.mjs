/**
 * [INPUT]: 依赖云电脑设备页预览、真实表单样式、Vite 与本机 Chromium。
 * [OUTPUT]: 验证设备页的十语独立服务升级指引、表单布局与旧申请恢复。十语切换覆盖分页、实例启停删除确认、单价与已付费截止时间，并核对实际提交的目标和代次。法语申请遭配额拒绝时核对停机仍占名额的提示。
 * [POS]: 云电脑设备页浏览器回归。控制面替身模拟创建成功后回执丢失。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { listenViteServer } from './helpers/vite-server.mjs'
import { DESKTOP_LOCALES } from '@monkeyai/protocol/desktop-locale'

const root = fileURLToPath(new URL('../', import.meta.url))
const cacheDir = mkdtempSync(join(tmpdir(), 'monkeyai-cloud-form-'))
const server = await listenViteServer({ root, cacheDir, logLevel: 'error' })
async function switchLanguage(page, locale) {
  await page.evaluate(async locale => {
    const { setLocale } = await import('/src/shared/i18n/index.ts')
    await setLocale(locale)
  }, locale)
  await page.waitForFunction(locale => document.documentElement.lang === locale, locale)
}
const previewUrl = `http://127.0.0.1:${server.port}/test/cloud-computers-preview.html`
async function checkCreateRecovery(page, choice) {
  const attempts = []
  await page.exposeFunction('recordCreateAttempt', params => attempts.push(params))
  for (const legacy of [true, false]) {
    await page.goto(previewUrl)
    const open = page.getByRole('button', { name: '申请云电脑', exact: true })
    await open.waitFor()
    await page.evaluate(legacy => {
      const request = window.monkeyai.accountRequest
      window.monkeyai.accountRequest = async (method, params) => {
        if (legacy && method.endsWith('/images')) return { result: { data: null } }
        if (!method.endsWith('/change')) return request(method, params)
        await window.recordCreateAttempt(params)
        const receiptKey = 'accepted-create:' + params.request_key
        let receipt = sessionStorage.getItem(receiptKey)
        if (!receipt) {
          receipt = JSON.stringify(await request(method, params))
          sessionStorage.setItem(receiptKey, receipt)
        }
        if (legacy) throw new Error('创建已受理，回执丢失')
        return JSON.parse(receipt)
      }
    }, legacy)
    await open.click()
    const dialog = page.getByRole('dialog', { name: '申请云电脑' })
    await dialog.getByRole('textbox').fill('跨版本恢复')
    await dialog.getByRole('combobox', { name: '配置' }).click()
    await page.getByRole('option').first().click()
    if (!legacy) {
      await dialog.getByRole('combobox', { name: '系统镜像' }).click()
      await page.getByRole('option', { name: 'Ubuntu', exact: true }).click()
    }
    await dialog.getByRole('button', { name: '申请云电脑', exact: true }).click()
    if (legacy) {
      await dialog.getByRole('alert').waitFor()
      assert.equal(attempts.length, 2)
      assert.deepEqual(attempts[1], attempts[0])
      assert.ok(!Object.hasOwn(attempts[0], 'image_id'))
    } else {
      const recover = dialog.getByRole('button', { name: '恢复原申请' })
      await recover.waitFor()
      assert.equal(attempts.length, 2, '用户确认前不能发新申请')
      const recovery = page.getByRole('dialog').last()
      for (const { value } of DESKTOP_LOCALES) {
        await switchLanguage(page, value)
        assert.ok((await recovery.innerText()).includes('跨版本恢复'), value)
      }
      assert.equal(attempts.length, 2, '切换语言不能提交恢复或另建')
      const label = choice === 'recover' ? 'متابعة الطلب الأصلي' : 'إنشاء كمبيوتر آخر'
      await page.getByRole('button', { name: label }).click()
      await page.getByRole('dialog', { name: 'إنشاء كمبيوتر سحابي', exact: true }).waitFor({ state: 'hidden' })
      assert.equal(attempts.length, 3)
      if (choice === 'recover') assert.deepEqual(attempts[2], attempts[0], '恢复必须原样提交同一请求')
      else {
        const { request_key, image_id, ...body } = attempts[2]
        assert.notEqual(request_key, attempts[0].request_key)
        assert.equal(image_id, '10000000-0000-4000-8000-000000000602')
        assert.deepEqual(body, Object.fromEntries(Object.entries(attempts[0]).filter(([key]) => key !== 'request_key')))
      }
      const resources = await page.evaluate(() => Object.keys(sessionStorage).filter(key => key.startsWith('accepted-create:')).length)
      assert.equal(resources, choice === 'recover' ? 1 : 2)
    }
  }
}

let browser
try {
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  browser = await chromium.launch({ executablePath })
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  for (const width of [360, 1000]) {
    await page.setViewportSize({ width, height: 760 })
    await page.goto(previewUrl)
    await page.getByRole('button', { name: '申请云电脑', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '申请云电脑' })
    const trigger = dialog.getByRole('combobox', { name: '系统镜像' })
    await trigger.waitFor()
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth), '弹窗出现横向滚动')
    const value = trigger.locator('[data-slot="select-value"]')
    assert.ok(await value.evaluate(el => el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === 'ellipsis'), '长镜像名应以省略号收尾')
    const arrow = await trigger.locator('svg').boundingBox()
    const field = await dialog.getByRole('textbox').boundingBox()
    assert.ok(arrow && field && arrow.x + arrow.width <= field.x + field.width + 1, '下拉箭头超出表单右边界')
    for (const name of ['配置', '系统镜像', '宿主机']) {
      const title = dialog.getByText(name, { exact: true })
      const select = dialog.getByRole('combobox', { name, exact: true })
      await title.scrollIntoViewIfNeeded()
      const row = await title.boundingBox()
      const box = await select.boundingBox()
      assert.ok(row && box)
      await page.mouse.click(box.x + box.width / 2, row.y + row.height / 2)
      assert.equal(await select.getAttribute('aria-expanded'), 'false', name + '标题行留白不应展开菜单')
      await title.click({ position: { x: 4, y: 6 } })
      assert.equal(await select.getAttribute('aria-expanded'), 'false', name + '标题文字不应展开菜单')
    }
    await trigger.focus()
    await page.keyboard.press('ArrowDown')
    await page.getByRole('listbox').waitFor()
    await page.keyboard.press('Escape')
    await page.getByRole('listbox').waitFor({ state: 'hidden' })
    await trigger.click()
    const option = page.getByRole('option', { name: /registry\.example\.test/ })
    await option.waitFor()
    assert.ok(await option.evaluate(el => {
      const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()
      const range = document.createRange()
      range.selectNodeContents(text)
      return range.getClientRects().length > 1 && el.scrollWidth <= el.clientWidth
    }), '长镜像名应在选项内完整换行')
  }
  console.log('云电脑申请表单通过 360px 与 1000px 窗口布局检查')
  await page.setViewportSize({ width: 360, height: 760 })
  await page.goto(previewUrl)
  await page.getByRole('button', { name: '有新版，查看“m-dev”的升级步骤', exact: true }).click()
  const guide = page.getByRole('dialog')
  const foreground = {
    'zh-CN': '前台进程', 'en-US': 'foreground process', 'zh-TW': '前臺程序',
    'ja-JP': 'フォアグラウンド', 'ko-KR': '포그라운드', 'es-419': 'primer plano',
    'fr-FR': 'premier plan', 'de-DE': 'Vordergrundprozess', 'ru-RU': 'на переднем плане', ar: 'في مقدمة الطرفية',
  }
  for (const { value } of DESKTOP_LOCALES) {
    await switchLanguage(page, value)
    assert.ok((await guide.getByRole('heading').innerText()).includes('m-dev'), value)
    const description = await guide.innerText()
    for (const term of ['26.1125.9', '26.1125.10', foreground[value]]) assert.ok(description.includes(term), value + ' ' + term)
    assert.equal(await guide.locator('code').textContent(), 'sudo monkeyai-runtime upgrade')
    assert.equal(await guide.locator('pre').evaluate(el => getComputedStyle(el).direction), 'ltr')
    assert.ok(await guide.evaluate(el => el.scrollWidth <= el.clientWidth), value)
  }
  await page.keyboard.press('Escape')
  for (const choice of ['recover', 'separate']) {
    const recoveryPage = await browser.newPage({ reducedMotion: 'reduce' })
    try { await checkCreateRecovery(recoveryPage, choice) } finally { await recoveryPage.close() }
  }
  console.log('真实 IndexedDB 旧申请恢复复用原键，按所选镜像另建使用新键')

  await page.goto(previewUrl + '?scene=locale&devices=none')
  const cloud = page.locator('section').filter({ has: page.locator('[data-cloud-list]') }).last()
  await cloud.getByRole('button', { name: '申请云电脑' }).click()
  const form = page.getByRole('dialog').filter({ has: page.getByRole('textbox') }).last()
  await form.getByRole('textbox').fill('Dev-7')
  await form.getByRole('combobox', { name: '配置' }).click()
  await page.getByRole('option').first().click()
  await form.getByRole('textbox').focus()
  for (const { value } of DESKTOP_LOCALES) {
    await switchLanguage(page, value)
    const quote = await form.getByRole('status').innerText()
    const amounts = await page.evaluate(locale => [1234.000001, 0.125, 2468.500002].map(n =>
      new Intl.NumberFormat(locale, { maximumFractionDigits: 6 }).format(n)), value)
    for (const amount of amounts) assert.ok(quote.includes(amount), value + ' ' + amount)
    assert.equal(await form.getByRole('textbox').inputValue(), 'Dev-7')
    assert.ok(await form.getByRole('textbox').evaluate(el => el === document.activeElement))
    if (value === 'fr-FR') assert.ok(quote.includes('Gio'))
  }
  await switchLanguage(page, 'fr-FR')
  await page.evaluate(() => {
    const request = window.monkeyai.accountRequest
    window.monkeyai.accountRequest = async (method, params) => {
      if (!method.endsWith('/change') || params.action !== 'create') return request(method, params)
      window.monkeyai.accountRequest = request
      return { result: { data: null, error: { code: 'quota_exceeded' } } }
    }
  })
  await form.getByRole('button', { name: 'Créer un PC cloud', exact: true }).click()
  const quota = form.getByRole('alert')
  await quota.waitFor()
  assert.match(await quota.innerText(), /Les PC à l’arrêt comptent aussi/)
  assert.equal(await form.getByRole('textbox').inputValue(), 'Dev-7')
  await page.keyboard.press('Escape')
  await switchLanguage(page, 'zh-CN')
  await cloud.getByRole('button', { name: '下一页' }).click()
  await cloud.getByText('Cloud PC 21', { exact: true }).waitFor()
  await switchLanguage(page, 'es-419')
  await cloud.getByText('Página 2', { exact: true }).waitFor()
  await cloud.getByRole('button', { name: 'Anterior' }).click()
  const name = 'Atlas 7 · مختبر'
  const row = page.locator('[data-cloud-row]').filter({ hasText: name })
  await row.waitFor()
  const id = await row.getAttribute('data-cloud-row')
  const changes = []
  await page.exposeFunction('recordCloudChange', request => { changes.push(request) })
  await page.evaluate(() => {
    const request = window.monkeyai.accountRequest
    window.monkeyai.accountRequest = async (method, params) => {
      if (method.endsWith('/change')) await window.recordCloudChange(params)
      return request(method, params)
    }
  })
  for (const action of ['start', 'stop', 'delete']) {
    await switchLanguage(page, 'zh-CN')
    if (action === 'start') await row.getByRole('button', { name: '启动', exact: true }).click()
    else {
      await row.locator('button[aria-haspopup="menu"]').click()
      await page.getByRole('menuitem', { name: action === 'stop' ? '停止' : '删除', exact: true }).click()
    }
    const confirmation = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: new RegExp(name) }) }).last()
    const before = changes.length
    for (const { value } of DESKTOP_LOCALES) {
      await switchLanguage(page, value)
      const heading = await confirmation.getByRole('heading').first().innerText()
      assert.ok(heading.includes(name), value)
      if (value === 'ja-JP') assert.equal(heading, '「' + name + '」を' + { start: '起動', stop: '停止', delete: '削除' }[action] + 'しますか？')
      if (value === 'ar') assert.ok(heading.includes('\u2068' + name + '\u2069'), heading)
      if (action === 'start') {
        const amount = await page.evaluate(locale => new Intl.NumberFormat(locale, { maximumFractionDigits: 6 }).format(1234.000001), value)
        assert.ok((await confirmation.innerText()).includes(amount), value + ' ' + amount)
        const time = confirmation.locator('time')
        assert.equal(await time.getAttribute('datetime'), '2026-12-03T23:59:08Z')
        assert.ok(await time.evaluate((el, locale) => el.textContent === new Intl.DateTimeFormat(locale, {
          year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short',
        }).format(new Date(el.dateTime)), value), value)
      }
      assert.equal(changes.length, before, '切换语言不能触发云电脑操作')
    }
    if (action === 'stop') await page.keyboard.press('Escape')
    else await confirmation.getByRole('button', { name: action === 'start' ? 'تشغيل' : 'حذف', exact: true }).click()
    await confirmation.waitFor({ state: 'hidden' })
  }
  assert.deepEqual(changes.map(({ action, id, generation }) => ({ action, id, generation })), [
    { action: 'start', id, generation: 3 }, { action: 'delete', id, generation: 4 },
  ])
  // --- 服务端拒绝预付时保留当前实例。错误随语言更新，重新提交必须由用户发起。 ---
  await page.evaluate(() => {
    const request = window.monkeyai.accountRequest
    window.monkeyai.accountRequest = async (method, params) => {
      if (!method.endsWith('/change')) return request(method, params)
      await window.recordCloudChange(params)
      return { result: { data: null, error: { code: 'insufficient_credits' } } }
    }
  })
  const second = page.locator('[data-cloud-row]').filter({ has: page.getByRole('button', { name: 'Cloud PC 2', exact: true }) })
  const secondId = await second.getAttribute('data-cloud-row')
  await second.getByRole('button', { name: 'تشغيل', exact: true }).click()
  const rejected = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: /Cloud PC 2/ }) }).last()
  await rejected.getByRole('button', { name: 'تشغيل', exact: true }).click()
  const error = rejected.getByRole('alert')
  await error.waitFor()
  const messages = new Set()
  for (const { value } of DESKTOP_LOCALES) {
    await switchLanguage(page, value)
    const reason = await error.innerText()
    messages.add(reason)
    if (value === 'ko-KR') assert.match(reason, /한 시간 요금을 선결제할 크레딧/)
    if (value === 'ru-RU') assert.match(reason, /баллов для предоплаты одного часа/)
    if (value === 'ar') assert.match(reason, /رصيد النقاط لا يكفي/)
  }
  assert.equal(messages.size, DESKTOP_LOCALES.length)
  assert.equal(changes.length, 3)
  assert.equal(changes[2].id, secondId)
  console.log('十语启停删除、预付费用和截止时间、余额不足与西语分页通过')
} finally {
  await browser?.close()
  await server.close()
  rmSync(cacheDir, { recursive: true, force: true })
}
