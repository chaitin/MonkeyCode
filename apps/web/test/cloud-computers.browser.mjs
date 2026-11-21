/**
 * [INPUT]: 依赖云电脑设备页预览、真实表单样式、Vite 与本机 Chromium。
 * [OUTPUT]: 验证选择框的点击范围、长镜像名在宽窄窗口的布局，以及跨页面升级后从 IndexedDB 恢复旧申请的原键和原请求体。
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

const root = fileURLToPath(new URL('../', import.meta.url))
const cacheDir = mkdtempSync(join(tmpdir(), 'monkeyai-cloud-form-'))
const server = await listenViteServer({ root, cacheDir, logLevel: 'error' })
let browser
try {
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  browser = await chromium.launch({ executablePath })
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  for (const width of [360, 1000]) {
    await page.setViewportSize({ width, height: 760 })
    await page.goto(`http://127.0.0.1:${server.port}/test/cloud-computers-preview.html`)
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
  const attempts = []
  await page.exposeFunction('recordCreateAttempt', params => attempts.push(params))
  for (const legacy of [true, false]) {
    await page.reload()
    const open = page.getByRole('button', { name: '申请云电脑', exact: true })
    await open.waitFor()
    await page.evaluate(legacy => {
      const request = window.monkeyai.accountRequest
      window.monkeyai.accountRequest = async (method, params) => {
        if (legacy && method.endsWith('/images')) return { result: { data: null } }
        if (!method.endsWith('/change')) return request(method, params)
        await window.recordCreateAttempt(params)
        let receipt = sessionStorage.getItem('accepted-create')
        if (!receipt) {
          receipt = JSON.stringify(await request(method, params))
          sessionStorage.setItem('accepted-create', receipt)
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
    if (!legacy) await dialog.getByRole('combobox', { name: '系统镜像' }).waitFor()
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
      await recover.click()
      await dialog.waitFor({ state: 'hidden' })
      assert.deepEqual(attempts.slice(2), [attempts[0]], '恢复必须原样提交同一请求')
    }
  }
  console.log('旧申请回执丢失后，升级表单通过真实 IndexedDB 原键恢复')
} finally {
  await browser?.close()
  await server.close()
  rmSync(cacheDir, { recursive: true, force: true })
}
