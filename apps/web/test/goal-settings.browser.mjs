/**
 * [INPUT]: 真实设置页面、Goal 入口和隔离 ACP 配置夹具。
 * [OUTPUT]: 验证目标设置命名、2 亿 Token 系统默认预算、当前自定义预算与恢复默认、草稿隔离、默认预算输入、保存、重载、清除、新目标继承和旧目标保留，以及中文桌面与英文暗色窄窗，核对加号菜单入口、正文开头的目标标识及原有已启动模式标签。
 * [POS]: WEB_PREVIEW_URL=http://localhost:5180 node apps/web/test/goal-settings.browser.mjs；不连接真实账号或模型，不代替 Win7 真机验收。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { chromium } from 'playwright'

const base = process.env.WEB_PREVIEW_URL
if (!base) throw new Error('请指定已启动前端的 WEB_PREVIEW_URL')
mkdirSync(resolve('.cache'), { recursive: true })
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const page = await browser.newPage({ viewport: { width: 1133, height: 760 } })
page.setDefaultTimeout(15000)
const errors = []
page.on('pageerror', error => errors.push(error.message))
await page.route('**/*', route => /^https?:/.test(route.request().url()) && !route.request().url().startsWith(base) ? route.abort() : route.continue())
const open = query => page.goto(new URL('test/session-controls-preview.html?' + query, base).href)
const chooseGoal = async (english = false) => {
  await page.getByRole('button', { name: english ? 'More actions' : '更多操作', exact: true }).click()
  await page.getByRole('menuitem', { name: english ? 'Goal' : '目标', exact: true }).click()
}
const input = () => page.locator('#goal-default-budget')
const save = (name = '保存') => page.getByRole('button', { name, exact: true })
const saved = budget => page.waitForFunction(value => document.documentElement.dataset.savedGoalBudget === JSON.stringify(value), budget)
try {
  await open('scene=home&goal&goal-settings&settings=goals&background&theme=light')
  await input().waitFor()
  assert.equal(await input().inputValue(), '200000000')
  await page.getByRole('status').filter({ hasText: '当前默认预算：200,000,000 Token' }).waitFor()
  assert.equal(await save().isDisabled(), true)
  assert.equal(await page.getByRole('button', { name: '目标', exact: true }).getAttribute('aria-current'), 'page')
  for (const value of ['0', '-1', '1.5', '1e3', '9007199254740992']) {
    await input().fill(value)
    assert.equal(await input().getAttribute('aria-invalid'), 'true')
    assert.equal(await save().isDisabled(), true)
  }
  await input().fill('50000')
  assert.equal(await page.getByRole('status').filter({ hasText: '当前默认预算：200,000,000 Token' }).count(), 1)
  await save().click()
  await saved(50_000)
  await save().waitFor()
  assert.equal(await save().isDisabled(), true)
  await page.getByRole('status').filter({ hasText: '当前默认预算：50,000 Token' }).waitFor()
  await page.getByRole('dialog').screenshot({ path: resolve('.cache/goal-budget-settings-light.png') })
  await page.reload()
  await input().waitFor()
  assert.equal(await input().inputValue(), '50000', '重载后预算必须回显')
  assert.equal(await page.getByRole('status').filter({ hasText: '当前默认预算：50,000 Token' }).count(), 1)
  await page.getByRole('button', { name: '关闭设置', exact: true }).click()
  assert.equal(await page.locator('.composer-goal-chip').count(), 0)
  await chooseGoal()
  assert.equal((await page.locator('.composer-goal-prefix').textContent()).trim(), '目标')
  await page.setViewportSize({ width: 360, height: 740 })
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
  await page.setViewportSize({ width: 1133, height: 760 })
  await page.locator('.composer-input').fill('验证默认预算用于新目标')
  await page.locator('.composer-input').press('Enter')
  await page.waitForFunction(() => document.querySelector('.composer-goal-time')?.textContent.trim() === '0 / 5万')
  assert.equal((await page.locator('.composer-goal-chip').textContent()).trim(), '目标模式')

  await open('scene=session&goal=budgeted&goal-settings&settings=goals&background&theme=light')
  await input().waitFor()
  await input().fill('75000')
  await save().click()
  await saved(75_000)
  await page.getByRole('button', { name: '关闭设置', exact: true }).click()
  assert.equal((await page.locator('.composer-goal-time').textContent()).trim(), '1.3万 / 5万', '默认值变更不能修改已有目标')

  await open('scene=home&goal&goal-settings&settings=goals&background&theme=light')
  await input().waitFor()
  assert.equal(await input().inputValue(), '75000')
  await input().fill('')
  await save().click()
  await saved(200_000_000)
  await page.getByRole('status').filter({ hasText: '当前默认预算：200,000,000 Token' }).waitFor()
  await page.reload()
  await input().waitFor()
  assert.equal(await input().inputValue(), '200000000')
  await page.getByRole('button', { name: '关闭设置', exact: true }).click()
  await chooseGoal()
  await page.locator('.composer-input').fill('验证清除后的新目标')
  await page.locator('.composer-input').press('Enter')
  await page.locator('.composer-goal-time').waitFor()
  assert.equal((await page.locator('.composer-goal-time').textContent()).trim(), '0 / 2亿')

  await page.setViewportSize({ width: 360, height: 740 })
  await open('scene=home&goal&goal-settings&settings=goals&background&theme=dark&lang=en')
  await input().waitFor()
  assert.equal(await input().getAttribute('inputmode'), 'numeric')
  await page.getByRole('status').filter({ hasText: 'Current default budget: 200,000,000 tokens' }).waitFor()
  assert.equal(await page.getByLabel('Default token budget', { exact: true }).count(), 1)
  await input().fill('10000')
  await input().press('Enter')
  await saved(10_000)
  await save('Save').waitFor()
  assert.equal(await save('Save').isDisabled(), true)
  await page.getByRole('status').filter({ hasText: 'Current default budget: 10,000 tokens' }).waitFor()
  await input().evaluate(element => element.scrollIntoView({ block: 'center' }))
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
  await page.screenshot({ path: resolve('.cache/goal-budget-settings-dark-narrow-en.png') })
  await page.getByRole('button', { name: 'Close settings', exact: true }).click()
  assert.equal(await page.locator('.composer-goal-chip').count(), 0)
  await chooseGoal(true)
  assert.equal((await page.locator('.composer-goal-prefix').textContent()).trim(), 'Goal')
  await page.locator('.composer-input').fill('Verify the English goal label')
  await page.locator('.composer-input').press('Enter')
  await page.locator('[data-goal-status="active"]').waitFor()
  assert.equal((await page.locator('.composer-goal-chip').textContent()).trim(), 'Goal')
  for (const [locale, draft, value] of [['ar', '٧٥٠٠٠', 75000], ['ja-JP', '３２０００', 32000]]) {
    await open('scene=home&goal&goal-settings&settings=goals&background&theme=dark&lang=' + locale)
    await input().fill(draft)
    await input().press('Enter')
    await saved(value)
    await page.reload()
    await input().waitFor()
    const expected = await page.evaluate(({ locale, value }) => value.toLocaleString(locale, { useGrouping: false }), { locale, value })
    assert.equal(await input().inputValue(), expected)
    assert.equal(await input().getAttribute('aria-invalid'), null)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
  }
  assert.deepEqual(errors, [])
  console.log('默认预算浏览器验收通过：保存、重载、清除、新旧目标隔离、阿语和日语数字输入与窄窗。')
} finally {
  await browser.close()
}
