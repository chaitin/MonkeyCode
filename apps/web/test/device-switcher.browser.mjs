/**
 * [INPUT]: 依赖真实工作台预览、Vite、生产样式与 Chromium。
 * [OUTPUT]: 验证顶部设备入口与窗口按钮分置两端、入口与菜单的设备系统图标、菜单边缘对齐、单设备隐藏与新增恢复、目录失败重试、窗口几何变化、缩放和四主题；保留状态、改名与安装回归。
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
  assert.ok(Math.abs(bounds.x + bounds.width - 1268) < 1 && bounds.y >= 0 && bounds.y + bounds.height <= titlebar.height, 'macOS device entry sits opposite the traffic lights')
  assert.equal(await page.locator('.app-sidebar').getByRole('button', { name: /切换设备/ }).count(), 0)
  assert.equal(await page.locator('.app-viewport').getByRole('button', { name: /切换设备/ }).count(), 0)
  await page.screenshot({ animations: 'disabled', path: join(output, 'local-sidebar.png') })
  await local.click()
  const windows = page.getByRole('menuitemradio', { name: /Windows 工作站/ })
  await windows.waitFor()
  assert.equal(await local.getByRole('img', { name: 'macOS', exact: true }).count(), 1)
  assert.equal(await page.getByRole('menuitemradio', { name: /这台电脑/ }).getByRole('img', { name: 'macOS', exact: true }).count(), 1)
  await page.waitForFunction(() => {
    const trigger = document.querySelector('.device-switcher-trigger').getBoundingClientRect()
    const menu = document.querySelector('[role="menu"]').getBoundingClientRect()
    return Math.abs(trigger.right - menu.right) < 1
  })
  assert.equal(await windows.getByRole('img', { name: 'Windows', exact: true }).count(), 1)
  assert.equal(await page.getByRole('menuitemradio', { name: /Linux 开发机/ }).getByRole('img', { name: 'Linux', exact: true }).count(), 1)
  assert.equal(await page.getByRole('menuitemradio', { name: /这台电脑/ }).getAttribute('aria-checked'), 'true')
  await page.screenshot({ animations: 'disabled', path: join(output, 'device-menu.png') })
  await page.getByRole('menuitemradio', { name: /Linux 开发机/ }).locator('[data-device-status]').hover()
  await page.getByRole('tooltip').waitFor()
  assert.match(await page.getByRole('tooltip').innerText(), /联网.*启动运行服务/)
  await windows.click()
  assert.deepEqual(await page.evaluate(() => JSON.parse(document.documentElement.dataset.deviceAction)), { open: '10000000-0000-4000-8000-000000000004', newWindow: true })
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await page.getByRole('dialog').waitFor()
  await page.getByRole('navigation', { name: '设置', exact: true }).getByRole('button', { name: '设备', exact: true }).click()
  const windowsRow = page.locator('[data-device-row]').filter({ hasText: 'Windows 工作站' })
  const linuxRow = page.locator('[data-device-row]').filter({ hasText: 'Linux 开发机' })
  const localRow = page.locator('[data-device-row="local"]')
  await windowsRow.getByRole('button', { name: '打开“Windows 工作站”', exact: true }).waitFor()
  assert.equal(await windowsRow.getByRole('button').count(), 2)
  assert.equal(await windowsRow.getByRole('button', { name: '打开“Windows 工作站”', exact: true }).innerText(), '打开')
  assert.equal(await localRow.getByRole('img', { name: 'macOS', exact: true }).count(), 1)
  assert.equal(await windowsRow.getByRole('img', { name: 'Windows', exact: true }).count(), 1)
  assert.equal(await linuxRow.getByRole('img', { name: 'Linux', exact: true }).count(), 1)
  assert.equal(await localRow.getByRole('button').count(), 1)
  assert.equal(await linuxRow.getByRole('button', { name: /管理/ }).isDisabled(), false)
  assert.equal(await page.getByRole('button', { name: '打开', exact: true }).count(), 0)
  assert.equal(await page.getByRole('button', { name: '在新窗口打开', exact: true }).count(), 0)
  assert.equal(await linuxRow.getByRole('button', { name: /打开/ }).count(), 0)
  await page.evaluate(() => { delete document.documentElement.dataset.deviceAction })
  await windowsRow.getByRole('button', { name: '打开“Windows 工作站”', exact: true }).click()
  assert.deepEqual(await page.evaluate(() => JSON.parse(document.documentElement.dataset.deviceAction)), { open: '10000000-0000-4000-8000-000000000004', newWindow: true })
  assert.equal(await page.getByRole('dialog').count(), 1, 'opening a device leaves Settings open')
  await windowsRow.getByRole('button', { name: /管理/ }).click()
  await page.getByRole('menuitem', { name: '重命名', exact: true }).click()
  const renameDialog = page.getByRole('dialog').last()
  await page.getByLabel('设备名称', { exact: true }).fill('中'.repeat(43))
  assert.equal(await renameDialog.getByRole('button', { name: '保存', exact: true }).isDisabled(), true)
  await page.getByLabel('设备名称', { exact: true }).fill('办公电脑')
  await page.evaluate(() => { document.documentElement.dataset.renameFailure = 'true' })
  await renameDialog.getByRole('button', { name: '保存', exact: true }).click()
  await renameDialog.getByRole('alert').waitFor()
  assert.equal(await page.getByLabel('设备名称', { exact: true }).inputValue(), '办公电脑')
  await page.evaluate(() => { delete document.documentElement.dataset.renameFailure })
  await renameDialog.getByRole('button', { name: '保存', exact: true }).click()
  await page.waitForFunction(() => document.querySelectorAll('[role="dialog"]').length === 1)
  await page.getByRole('dialog').getByText('办公电脑', { exact: true }).waitFor()
  await page.screenshot({ animations: 'disabled', path: join(output, 'application-settings.png') })
  await page.getByRole('button', { name: '添加设备', exact: true }).click()
  await page.screenshot({ animations: 'disabled', path: join(output, 'add-device-choice.png') })
  await page.getByRole('button', { name: '独立运行', exact: true }).click()
  await page.getByText('当前客户端未配置安装包下载，请联系管理员。', { exact: true }).waitFor()
  assert.equal(await page.getByRole('button', { name: '复制安装命令', exact: true }).count(), 0)
  assert.equal(await page.getByRole('dialog').last().getByRole('textbox').count(), 0)
  assert.equal(await page.getByRole('dialog').last().getByRole('button', { name: '重试', exact: true }).count(), 0)
  await page.screenshot({ animations: 'disabled', path: join(output, 'add-standalone-unavailable.png') })
  await page.getByRole('dialog').last().getByRole('button', { name: '返回', exact: true }).click()
  await page.getByRole('button', { name: '通过设备 ID 连接', exact: true }).click()
  await page.getByLabel('设备 ID', { exact: true }).fill('10000000-0000-4000-8000-000000000005')
  await page.screenshot({ animations: 'disabled', path: join(output, 'connect-by-id.png') })
  await page.getByRole('dialog').last().getByRole('button', { name: '打开设备', exact: true }).click()
  await page.getByText('正在等待该设备上线…', { exact: true }).waitFor()
  await page.getByRole('button', { name: '取消等待', exact: true }).click()
  await page.evaluate(() => { document.documentElement.dataset.installedDeviceOnline = 'true' })
  await page.getByRole('dialog').last().getByRole('button', { name: '打开设备', exact: true }).click()
  await page.waitForFunction(() => document.querySelectorAll('[role="dialog"]').length === 1)
  assert.deepEqual(await page.evaluate(() => JSON.parse(document.documentElement.dataset.deviceAction)), { open: '10000000-0000-4000-8000-000000000005', newWindow: true })
  await page.getByRole('button', { name: '关闭设置', exact: true }).click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  await local.click()
  await page.getByRole('menuitemradio', { name: /办公电脑/ }).waitFor()
  assert.equal(await page.getByRole('menuitemradio', { name: /Windows 工作站/ }).count(), 0)

  await page.goto(base + '&sidebar&installer=ready')
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await page.getByRole('navigation', { name: '设置', exact: true }).getByRole('button', { name: '设备', exact: true }).click()
  await page.getByRole('button', { name: '添加设备', exact: true }).click()
  await page.getByRole('button', { name: '独立运行', exact: true }).click()
  await page.getByRole('button', { name: '复制安装命令', exact: true }).waitFor()
  assert.equal(await page.getByRole('dialog').last().getByRole('textbox').count(), 0)
  await page.screenshot({ animations: 'disabled', path: join(output, 'add-standalone-install.png') })
  await page.getByRole('button', { name: '下载安装文件', exact: true }).click()
  await page.getByText('将安装文件传到 Linux x64 设备，命名为 monkeyai-runtime，再执行安装命令。', { exact: true }).waitFor()
  await page.getByRole('button', { name: '查看已有设备', exact: true }).click()
  await page.waitForFunction(() => document.querySelectorAll('[role="dialog"]').length === 1)
  assert.equal(await page.getByRole('dialog').count(), 1, 'finishing installation returns to the device list')

  await page.goto(base + '&sidebar&device=win')
  const remote = page.getByRole('button', { name: '切换设备，当前为Windows 工作站' })
  await remote.waitFor()
  assert.equal(await remote.getAttribute('title'), 'Windows 工作站')
  await remote.getByRole('img', { name: 'Windows', exact: true }).waitFor()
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
  assert.equal(await remote.getAttribute('title'), 'Windows 工作站')
  await page.mouse.move(900, 650)
  await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-container"]')?.getBoundingClientRect().width <= 50)
  const collapsed = await remote.boundingBox()
  assert.ok(Math.abs(collapsed.x + collapsed.width - 1268) < 1 && collapsed.y >= 0 && collapsed.y + collapsed.height <= 32, 'sidebar collapse preserves the device name at the window edge')
  assert.match(await remote.innerText(), /Windows 工作站/)
  await page.screenshot({ animations: 'disabled', path: join(output, 'collapsed-dark.png') })
  await remote.click()
  await page.getByRole('menuitemradio', { name: /这台电脑/ }).click()
  assert.deepEqual(await page.evaluate(() => JSON.parse(document.documentElement.dataset.deviceAction)), { local: true })

  const longName = '研发工作站用于项目与文档协作'.repeat(6)
  for (const platform of ['darwin', 'win32', 'linux']) {
    await page.setViewportSize({ width: 800, height: 700 })
    await page.goto(base + '&sidebar&device=win&platform=' + platform + '&device-name=' + encodeURIComponent(longName))
    const entry = page.getByRole('button', { name: '切换设备，当前为' + longName })
    await entry.waitFor()
    assert.equal(await entry.getAttribute('title'), longName)
    for (const scale of [0.85, 1, 1.2]) {
      await page.evaluate(value => document.documentElement.style.setProperty('--ui-scale', String(value)), scale)
      const rect = await entry.boundingBox()
      const safeInset = 150 / scale
      const edge = 12 / scale
      if (platform === 'darwin') {
        assert.ok(Math.abs(rect.x + rect.width - 800 + edge) < 1 && rect.x >= safeInset, 'macOS device entry stays at the right edge and clears traffic lights')
      } else {
        assert.ok(Math.abs(rect.x - edge) < 1 && rect.x + rect.width <= 800 - safeInset, 'Windows and Linux device entries stay at the left edge and clear window buttons')
      }
      assert.ok(Math.abs(rect.height * scale - 28) < 0.1, 'titlebar control keeps its native size under UI scaling')
      const icon = await entry.locator('.device-switcher-icon > svg').boundingBox()
      assert.ok(Math.abs(icon.width * scale - 14) < 0.1 && Math.abs(icon.height * scale - 14) < 0.1, 'system icons keep their native size under UI scaling')
      assert.equal(await entry.locator('.truncate').evaluate(node => node.scrollWidth > node.clientWidth), true, 'long device names are truncated')
    }
    await entry.focus()
    await page.keyboard.press('ArrowDown')
    await page.getByRole('menu').waitFor()
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => document.activeElement === document.querySelector('.device-switcher-trigger'))
    assert.equal(await entry.evaluate(node => node === document.activeElement), true, 'Escape restores focus to the titlebar entry')
    await page.screenshot({ animations: 'disabled', path: join(output, 'titlebar-' + platform + '.png') })
  }

  await page.goto(base + '&sidebar&single-device')
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await page.getByRole('navigation', { name: '设置', exact: true }).getByRole('button', { name: '设备', exact: true }).click()
  await page.locator('[data-device-row="local"]').waitFor()
  assert.equal(await page.locator('[data-device-row]').count(), 1)
  assert.equal(await page.locator('.device-switcher-trigger').count(), 0, 'a confirmed local-only account does not show a switcher')
  await page.evaluate(() => { document.documentElement.dataset.additionalDevice = 'true' })
  await page.getByRole('button', { name: '关闭设置', exact: true }).click()
  await local.waitFor()
  await page.evaluate(() => { delete document.documentElement.dataset.additionalDevice; window.dispatchEvent(new Event('focus')) })
  await page.locator('.device-switcher-trigger').waitFor({ state: 'hidden' })

  await page.goto(base + '&device=win&single-device')
  await remote.waitFor()
  assert.match(await remote.innerText(), /Windows 工作站/, 'remote workbenches always identify the execution device')

  await page.goto(base + '&sidebar&device-list-failure')
  await local.waitFor()
  await local.click()
  await page.getByRole('alert').waitFor()
  await page.evaluate(() => { document.documentElement.dataset.deviceListFailure = 'false' })
  await page.keyboard.press('Escape')
  await local.click()
  await page.getByRole('menuitemradio', { name: /Windows 工作站/ }).waitFor()
  await page.getByRole('alert').waitFor({ state: 'hidden' })
  await page.keyboard.press('Escape')

  const geometryPage = await browser.newPage({ viewport: { width: 1000, height: 700 } })
  geometryPage.on('pageerror', error => errors.push(error.message))
  try {
    await geometryPage.addInitScript(() => {
      const overlay = Object.assign(new EventTarget(), {
        visible: true,
        getTitlebarAreaRect: () => new DOMRect(document.documentElement.dataset.controlsSide === 'right' ? 0 : 138, 0, innerWidth - 138, 32),
      })
      Object.defineProperty(navigator, 'windowControlsOverlay', { value: overlay, configurable: true })
    })
    await geometryPage.goto(base + '&platform=linux')
    await geometryPage.locator('.device-switcher[data-side="right"]').waitFor()
    await geometryPage.evaluate(() => {
      document.documentElement.dataset.controlsSide = 'right'
      navigator.windowControlsOverlay.dispatchEvent(new Event('geometrychange'))
    })
    await geometryPage.locator('.device-switcher[data-side="left"]').waitFor()
    await geometryPage.getByRole('button', { name: /切换设备/ }).click()
    await geometryPage.getByRole('menu').waitFor()
    await geometryPage.waitForFunction(() => {
      const trigger = document.querySelector('.device-switcher-trigger').getBoundingClientRect()
      const menu = document.querySelector('[role="menu"]').getBoundingClientRect()
      return Math.abs(trigger.left - menu.left) < 1
    })
  } finally { await geometryPage.close() }

  for (const theme of ['light', 'dark', 'century-blue', 'textured-gray']) {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(base + '&sidebar&background&theme=' + theme)
    await local.waitFor()
    const appearance = await local.evaluate(node => {
      const style = getComputedStyle(node)
      return { weight: style.fontWeight, regular: getComputedStyle(document.documentElement).getPropertyValue('--weight-regular').trim(), shadow: style.boxShadow, drag: style.getPropertyValue('-webkit-app-region') }
    })
    assert.equal(appearance.weight, appearance.regular, 'titlebar names keep the shared regular weight in every theme')
    assert.equal(appearance.shadow, 'none', 'device entry stays flat in embossed themes')
    assert.equal(appearance.drag, 'no-drag', 'the device entry accepts clicks inside the native drag strip')
    const dragPoint = await page.evaluate(() => Boolean(document.elementFromPoint(innerWidth / 2 - 180, 16)?.closest('.app-titlebar')))
    assert.equal(dragPoint, true, 'blank titlebar space remains draggable')
    await page.screenshot({ animations: 'disabled', path: join(output, 'titlebar-' + theme + '.png') })
  }

  for (const [label, viewport, query] of [
    ['devices-light', { width: 1280, height: 850 }, ''],
    ['devices-dark', { width: 1000, height: 760 }, '&dark'],
    ['devices-narrow', { width: 390, height: 844 }, ''],
  ]) {
    await page.setViewportSize({ width: 1280, height: 850 })
    await page.goto(base + '&sidebar&many-devices' + query)
    await page.getByRole('button', { name: '设置', exact: true }).click()
    await page.getByRole('navigation', { name: '设置', exact: true }).getByRole('button', { name: '设备', exact: true }).click()
    await page.setViewportSize(viewport)
    await page.locator('[data-device-row]').last().waitFor()
    assert.equal(await page.locator('[data-device-row]').count(), 9)
    const openButton = page.getByRole('button', { name: '打开“Windows 工作站”', exact: true })
    assert.equal(await openButton.isVisible(), true, 'opening is discoverable without hover')
    assert.equal(await openButton.innerText(), '打开')
    assert.equal(await page.getByRole('button', { name: '重命名', exact: true }).count(), 0, 'rename lives in the row menu')
    assert.equal(await page.getByRole('button', { name: '刷新状态', exact: true }).count(), 1)
    assert.equal(await page.getByRole('region', { name: '这台电脑', exact: true }).getByText('远程访问已关闭', { exact: true }).count(), 0, 'the switch communicates the normal off state')
    assert.equal(await page.locator('[data-settings-scroll]').evaluate(el => el.scrollWidth <= el.clientWidth + 1), true, 'device settings must not overflow horizontally')
    if (viewport.width >= 640) {
      const heights = await page.locator('[data-device-row="remote"]').evaluateAll(rows => rows.map(row => row.getBoundingClientRect().height))
      assert.ok(heights.every(height => height <= 64), 'device rows remain compact')
    }
    await page.screenshot({ animations: 'disabled', path: join(output, label + '.png') })
  }
  const disabledStatus = page.locator('[data-device-row]').filter({ hasText: 'studio-MacBook-Pro.local' }).locator('[data-device-status]')
  await page.keyboard.press('Tab')
  await disabledStatus.focus()
  await page.getByRole('tooltip').waitFor()
  assert.equal(await page.getByRole('tooltip').innerText(), '在那台设备的「设置 → 设备」中开启远程访问。')
  await page.screenshot({ animations: 'disabled', path: join(output, 'device-status-tip.png') })
  await page.getByRole('button', { name: '刷新状态', exact: true }).focus()
  await page.getByRole('tooltip').waitFor({ state: 'hidden' })
  assert.equal(await page.locator('[data-device-row]').filter({ hasText: 'Windows 工作站' }).locator('[data-device-status]').count(), 0, 'the open button replaces the online status')
  const manage = page.getByRole('button', { name: '管理“Windows 工作站”', exact: true })
  await manage.focus()
  await page.keyboard.press('Enter')
  await page.getByRole('menuitem', { name: '重命名', exact: true }).waitFor()
  await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'menuitem')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await page.getByLabel('设备名称', { exact: true }).waitFor()
  assert.equal(await page.getByLabel('设备名称', { exact: true }).evaluate(el => document.activeElement === el), true)
  await page.screenshot({ animations: 'disabled', path: join(output, 'rename-narrow.png') })
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => document.querySelectorAll('[role="dialog"]').length === 1)
  assert.deepEqual(errors, [])
  process.stdout.write(`设备菜单与设置浏览器回归通过，截图：${output}\n`)
} finally {
  await browser.close()
  await server.close()
}
