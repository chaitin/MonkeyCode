/**
 * [INPUT]: 依赖真实工作台预览、Vite、生产样式与 Chromium。
 * [OUTPUT]: 验证侧栏、设置和安装后接入均在新窗口打开设备；覆盖等待、取消、设置保留及折叠布局。
 * [POS]: 手动界面回归：node apps/web/test/device-switcher.browser.mjs；仅使用合成账号和设备。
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
const server = await createServer({ root, configFile: join(root, 'vite.config.ts'), logLevel: 'error', server: { host: '127.0.0.1', port: 0 } })
await server.listen()
const address = server.httpServer.address()
const base = `http://127.0.0.1:${address.port}/test/session-controls-preview.html?scene=home&devices`
const output = mkdtempSync(join(tmpdir(), 'monkeyai-device-switcher-'))
const executablePath = existsSync(chromium.executablePath()) ? chromium.executablePath() : '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const browser = await chromium.launch({ executablePath, headless: true })
const errors = []
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(base + '&sidebar')
  const local = page.getByRole('button', { name: '切换设备，当前为这台电脑' })
  await local.waitFor()
  const titlebar = await page.locator('.app-titlebar').boundingBox()
  const brand = await page.locator('.sidebar-brand').boundingBox()
  assert.ok(titlebar.height >= 32 && brand.y >= titlebar.height, 'native window controls must have space above the sidebar brand')
  const bounds = await local.boundingBox()
  assert.ok(bounds.x < 256 && bounds.y < 110 && bounds.height <= 32, 'device entry belongs in the compact sidebar')
  assert.equal(await page.locator('.app-viewport').getByRole('button', { name: /切换设备/ }).count(), 0)
  await page.screenshot({ animations: 'disabled', path: join(output, 'local-sidebar.png') })
  await local.click()
  const windows = page.getByRole('menuitemradio', { name: /Windows 工作站/ })
  await windows.waitFor()
  assert.equal(await page.getByRole('menuitemradio', { name: '这台电脑' }).getAttribute('aria-checked'), 'true')
  await page.screenshot({ animations: 'disabled', path: join(output, 'device-menu.png') })
  await windows.click()
  assert.deepEqual(await page.evaluate(() => JSON.parse(document.documentElement.dataset.deviceAction)), { open: '10000000-0000-4000-8000-000000000004', newWindow: true })
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await page.getByRole('dialog').waitFor()
  await page.getByRole('navigation', { name: '设置', exact: true }).getByRole('button', { name: '设备', exact: true }).click()
  const windowsRow = page.getByRole('dialog').getByText('Windows 工作站', { exact: true }).locator('..').locator('..')
  const linuxRow = page.getByRole('dialog').getByText('Linux 开发机', { exact: true }).locator('..').locator('..')
  const localRow = page.getByRole('dialog').getByText('MacBook Pro · 这台电脑', { exact: true }).locator('..').locator('..')
  await windowsRow.getByRole('button', { name: '打开设备', exact: true }).waitFor()
  assert.equal(await windowsRow.getByRole('button').count(), 1)
  assert.equal(await localRow.getByRole('button').count(), 0)
  assert.equal(await page.getByRole('button', { name: '打开', exact: true }).count(), 0)
  assert.equal(await page.getByRole('button', { name: '在新窗口打开', exact: true }).count(), 0)
  assert.equal(await linuxRow.getByRole('button', { name: '打开设备', exact: true }).isDisabled(), true)
  await page.evaluate(() => { delete document.documentElement.dataset.deviceAction })
  await windowsRow.getByRole('button', { name: '打开设备', exact: true }).click()
  assert.deepEqual(await page.evaluate(() => JSON.parse(document.documentElement.dataset.deviceAction)), { open: '10000000-0000-4000-8000-000000000004', newWindow: true })
  assert.equal(await page.getByRole('dialog').count(), 1, 'opening a device leaves Settings open')
  await page.screenshot({ animations: 'disabled', path: join(output, 'application-settings.png') })
  await page.getByRole('button', { name: '添加设备', exact: true }).click()
  await page.getByRole('button', { name: /Linux 服务器/ }).click()
  await page.getByText('此客户端尚未配置服务器安装下载，请联系管理员。', { exact: true }).waitFor()
  assert.equal(await page.getByRole('button', { name: '复制安装命令', exact: true }).count(), 0)
  await page.getByText('连接已安装的设备', { exact: true }).click()
  await page.getByLabel('设备 ID', { exact: true }).fill('10000000-0000-4000-8000-000000000005')
  await page.screenshot({ animations: 'disabled', path: join(output, 'add-linux-server.png') })
  await page.getByRole('dialog').last().getByRole('button', { name: '打开设备', exact: true }).click()
  await page.getByText('正在等待该设备上线…', { exact: true }).waitFor()
  await page.getByRole('button', { name: '取消等待', exact: true }).click()
  await page.evaluate(() => { document.documentElement.dataset.installedDeviceOnline = 'true' })
  await page.getByRole('dialog').last().getByRole('button', { name: '打开设备', exact: true }).click()
  await page.waitForFunction(() => document.querySelectorAll('[role="dialog"]').length === 1)
  assert.deepEqual(await page.evaluate(() => JSON.parse(document.documentElement.dataset.deviceAction)), { open: '10000000-0000-4000-8000-000000000005', newWindow: true })
  await page.getByRole('dialog').locator('button[aria-label]').first().click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })

  await page.goto(base + '&sidebar&device=win')
  const remote = page.getByRole('button', { name: '切换设备，当前为Windows 工作站' })
  await remote.waitFor()
  assert.equal(await page.getByRole('button', { name: '在新窗口打开' }).count(), 0)
  await remote.click()
  await page.getByRole('menuitem', { name: '管理设备…' }).waitFor()
  assert.equal(await page.getByRole('menuitem', { name: '在新窗口打开' }).count(), 0)
  assert.equal(await page.getByRole('menuitem', { name: '关闭工作台' }).count(), 0)
  assert.equal(await page.getByRole('menuitemradio', { name: /Windows 工作站/ }).getAttribute('aria-checked'), 'true')
  await page.getByRole('menuitem', { name: '管理设备…' }).click()
  assert.deepEqual(await page.evaluate(() => JSON.parse(document.documentElement.dataset.deviceAction)), { settings: 'devices' })
  await page.getByRole('menu').waitFor({ state: 'hidden' })
  await remote.click()
  await page.getByRole('menuitem', { name: '管理设备…' }).waitFor()
  await page.screenshot({ animations: 'disabled', path: join(output, 'remote-menu.png') })

  await page.goto(base + '&device=win&dark')
  await remote.waitFor()
  await page.mouse.move(900, 650)
  await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-container"]')?.getBoundingClientRect().width <= 50)
  const collapsed = await remote.boundingBox()
  assert.ok(collapsed.width <= 40 && collapsed.x >= 0, 'collapsed device entry remains a usable sidebar icon')
  await page.screenshot({ animations: 'disabled', path: join(output, 'collapsed-dark.png') })
  await remote.click()
  await page.getByRole('menuitemradio', { name: '这台电脑' }).click()
  assert.deepEqual(await page.evaluate(() => JSON.parse(document.documentElement.dataset.deviceAction)), { local: true })
  assert.deepEqual(errors, [])
  process.stdout.write(`设备菜单与设置浏览器回归通过，截图：${output}\n`)
} finally {
  await browser.close()
  await server.close()
}
