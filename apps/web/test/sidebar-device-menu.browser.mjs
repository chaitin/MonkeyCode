/**
 * [INPUT]: 真实侧栏、共享设备列表、生产压缩样式与本机 Electron 现代版/22。
 * [OUTPUT]: 验证设备名自身悬停换圆形三点、菜单向右展开、点击与管理入口、当前勾选和切换、键盘恢复、目录刷新及失败重试、长名称和窄屏触达；并核对项目标题三点的圆形轮廓和右侧创建菜单；覆盖四主题和 Chromium 108 兼容样式。
 * 在同一窗口切换书写方向，测量侧栏占位、手柄和设备标识，复测阿语窄窗抽屉。
 * [POS]: node apps/web/test/sidebar-device-menu.browser.mjs；只使用隔离账号与设备，构建和截图写临时目录，不代替 Win7 真机验收。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, preview } from 'vite'
import { _electron } from 'playwright'
import { buildWin7Css } from '../../../scripts/build-win7-css.mjs'
import { electronEnvironment } from '../../desktop/scripts/electron-environment.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-sidebar-device-menu-'))
const outDir = join(output, 'dist-win7')
const entry = join(root, 'test/session-controls-preview.ts')
const config = { root, configFile: join(root, 'vite.config.ts'), mode: 'win7', logLevel: 'error' }
async function assertCircular(locator, label) {
  const shape = await locator.evaluate(node => {
    const rect = node.getBoundingClientRect()
    return { width: rect.width, height: rect.height, radius: getComputedStyle(node).borderTopLeftRadius }
  })
  const radius = parseFloat(shape.radius) * (shape.radius.endsWith('%') ? shape.width / 100 : 1)
  assert.equal(shape.width, shape.height, label + '的宽高相等')
  assert.ok(radius >= shape.width / 2, label + '的高亮与阴影轮廓为圆形：' + JSON.stringify(shape))
}

console.log('设备快捷菜单验收记录：' + output)
await build({ ...config, plugins: [{
  name: 'sidebar-device-menu-preview',
  transform(code, id) { if (id === entry) return "import '../src/app/legacy';\n" + code },
}], build: { outDir, cssCodeSplit: false, reportCompressedSize: false, rollupOptions: { input: join(root, 'test/session-controls-preview.html') } } })

for (const flavor of ['desktop', 'desktop-win7']) {
  if (flavor === 'desktop-win7') await buildWin7Css(outDir, { reportFile: join(output, 'win7-css.json'), pages: ['test/session-controls-preview.html'] })
  const server = await preview({ ...config, build: { outDir }, preview: { host: '127.0.0.1', port: 0 } })
  const url = server.resolvedUrls.local[0]
  const main = join(output, flavor + '.cjs')
  writeFileSync(main, [
    "const { app, BrowserWindow } = require('electron');",
    'app.setPath("userData", ' + JSON.stringify(join(output, flavor + '-profile')) + ');',
    'app.whenReady().then(() => { app.dock?.hide(); new BrowserWindow({ show: false, width: 1280, height: 900, useContentSize: true, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } }).loadURL("about:blank"); });',
  ].join('\n'))
  const load = createRequire(new URL('../../' + flavor + '/package.json', import.meta.url))
  let app
  try {
    app = await _electron.launch({ executablePath: load('electron'), args: [main], env: electronEnvironment(), timeout: 30000 })
    const page = await app.firstWindow()
    page.setDefaultTimeout(15000)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/*', route => /^https?:/.test(route.request().url()) && !route.request().url().startsWith(url) ? route.abort() : route.continue())
    const versions = await app.evaluate(() => ({ electron: process.versions.electron, chrome: process.versions.chrome }))
    const action = page.locator('button.sidebar-remote-action')
    const menu = page.locator('.sidebar-device-menu')
    const local = menu.getByRole('menuitemradio', { name: /这台电脑/ })
    const remote = menu.getByRole('menuitemradio', { name: /Windows 工作站/ })
    const visit = async (query = '', width = 1280) => {
      await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setContentSize(width, 900), width)
      await page.goto(url)
      await page.evaluate(() => localStorage.clear())
      await page.goto(new URL('test/session-controls-preview.html?scene=home&devices&sidebar&background' + query, url).href)
      if (width < 768) {
        await page.locator('.new-session-sidebar-toggle').click()
        await page.waitForFunction(() => {
          const drawer = document.querySelector('[data-mobile="true"]')
          if (!drawer) return false
          const rect = drawer.getBoundingClientRect()
          return drawer.dataset.side === 'right' ? Math.abs(innerWidth - rect.right) < 0.01 : Math.abs(rect.left) < 0.01
        })
      }
      await action.waitFor()
    }
    const open = async () => {
      await action.click()
      await menu.waitFor()
      await menu.getByRole('status').waitFor({ state: 'hidden' })
    }
    const screenshot = async name => {
      const image = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'))
      writeFileSync(join(output, flavor + '-' + name + '.png'), Buffer.from(image, 'base64'))
    }

    await visit('&resource-locale', 1432)
    // 十语预览入口随语言资源一起提供，双语版本仍运行下方设备交互回归。
    if (await page.evaluate(() => Boolean(window.resourceLocalePreview))) {
      for (const [language, side] of [['ar', 'right'], ['en-US', 'left'], ['ar', 'right']]) {
        await page.evaluate(language => window.resourceLocalePreview.setLocale(language), language)
        await page.locator(`.app-sidebar[data-side="${side}"]`).waitFor()
        const bounds = await page.evaluate(() => {
          const rect = selector => document.querySelector(selector).getBoundingClientRect().toJSON()
          return {
            panel: rect('.app-sidebar'), gap: rect('[data-slot="sidebar-gap"]'), main: rect('.app-viewport'),
            rail: rect('[data-slot="sidebar-rail"]'), label: rect('.sidebar-remote-label'), device: rect('.sidebar-remote-control'),
          }
        })
        const { panel, gap, main, rail, label, device } = bounds
        assert.deepEqual([panel.left, panel.right], [gap.left, gap.right], '侧栏与占位重合')
        const rtl = side === 'right'
        assert.ok(rtl ? main.right <= panel.left : panel.right <= main.left, '主区与侧栏分列')
        assert.ok(rtl ? device.right <= label.left : label.right <= device.left, '设备标识和导航文字分列')
        const divider = rtl ? panel.left : panel.right
        assert.ok(rail.left <= divider && rail.right >= divider, '手柄位于主区边界')
      }
      await screenshot('arabic-expanded')
      const rail = await page.locator('[data-slot="sidebar-rail"]').boundingBox()
      const sidebar = page.locator('.app-sidebar')
      const initialWidth = (await sidebar.boundingBox()).width
      await page.mouse.move(rail.x + rail.width / 2, rail.y + rail.height / 2)
      await page.mouse.down()
      await page.mouse.move(rail.x + rail.width / 2 - 40, rail.y + rail.height / 2, { steps: 8 })
      await page.mouse.up()
      await page.waitForFunction(width => document.querySelector('.app-sidebar').getBoundingClientRect().width >= width + 39, initialWidth)
      await sidebar.locator('[data-slot="sidebar-trigger"]').click()
      await page.locator('[data-layout-collapsible="icon"][data-side="right"]').waitFor()
      await page.locator('.sidebar-compact-expand').click()
      await action.waitFor()
      await open()
      assert.equal(await menu.getAttribute('data-side'), 'left')
      await visit('&lang=ar', 390)
      await page.waitForFunction(() => Math.abs(document.querySelector('[data-mobile="true"]').getBoundingClientRect().right - innerWidth) < 1)
    }

    for (const theme of ['light', 'dark', 'century-blue', 'textured-gray']) {
      for (const width of [1280, 390]) {
        await visit('&theme=' + theme, width)
        const mark = page.locator('.sidebar-remote-device')
        await page.locator('.sidebar-remote-label').hover()
        assert.equal(await mark.isVisible(), true, '整行悬停不隐藏本机名称')
        assert.equal(await action.evaluate(node => getComputedStyle(node).opacity), '0', '仅悬停行尾时才显示三点')
        const before = await action.boundingBox()
        await action.hover()
        assert.equal(await mark.isVisible(), false, '悬停设备名后隐藏原标识')
        assert.equal(await action.evaluate(node => getComputedStyle(node).opacity), '1')
        await assertCircular(action, '设备三点')
        assert.deepEqual(await action.boundingBox(), before, '三点替换不改变占位')
        assert.equal(await menu.count(), 0, '只悬停不展开菜单')
        const dialogsBefore = await page.getByRole('dialog').count()
        await open()
        assert.equal(await local.getAttribute('aria-checked'), 'true')
        assert.equal(await menu.getByRole('menuitemradio').count(), 2)
        assert.equal(await page.getByRole('dialog').count(), dialogsBefore, '点击三点不误开设置')
        const bounds = await menu.boundingBox()
        assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width && bounds.y >= 0 && bounds.y + bounds.height <= 900, '菜单不超出窗口：' + JSON.stringify({ flavor, theme, width, bounds }))
        if (width >= 768) {
          assert.equal(await menu.getAttribute('data-side'), 'right', '宽屏菜单与会话菜单一样向右展开')
          assert.ok(bounds.x >= before.x + before.width && Math.abs(bounds.y - before.y) < 1, '菜单在按钮右侧并对齐顶部')
        }
        await local.click()
        assert.equal(await menu.isVisible(), true, '当前设备不关闭菜单')
        assert.equal(await page.evaluate(() => document.documentElement.dataset.deviceAction), undefined)
        await screenshot(theme + '-' + width)
        await page.keyboard.press('Escape')
        await menu.waitFor({ state: 'hidden' })
        assert.equal(await action.evaluate(node => node === document.activeElement), true, '关闭后焦点回到三点按钮')
        await page.keyboard.press('ArrowDown')
        await menu.waitFor()
        await page.keyboard.press('Escape')
        await page.mouse.move(width - 1, 899)
        await page.keyboard.press('Tab')
        assert.equal(await mark.isVisible(), true, '移开且失焦后恢复设备标识')

        const projectsAction = page.locator('.sidebar-projects-action')
        await projectsAction.hover()
        const projectsBounds = await projectsAction.boundingBox()
        await assertCircular(projectsAction, '项目标题三点')
        await projectsAction.click()
        const projectsMenu = page.locator('.sidebar-projects-menu')
        await projectsMenu.waitFor()
        if (width >= 768) {
          assert.equal(await projectsMenu.getAttribute('data-side'), 'right', '创建项目菜单向右展开')
          const bounds = await projectsMenu.boundingBox()
          assert.ok(bounds.x >= projectsBounds.x + projectsBounds.width && Math.abs(bounds.y - projectsBounds.y) < 1, '创建菜单在按钮右侧并对齐顶部')
        }
        await screenshot('projects-' + theme + '-' + width)
        await projectsMenu.getByRole('menuitem', { name: '创建项目', exact: true }).click()
        await page.getByRole('heading', { name: '创建项目', exact: true }).waitFor()
        await page.getByRole('dialog').last().getByRole('button', { name: '取消', exact: true }).last().click()
      }
    }

    await visit()
    await open()
    await remote.click()
    assert.deepEqual(await page.evaluate(() => JSON.parse(document.documentElement.dataset.deviceAction)), { open: '10000000-0000-4000-8000-000000000004', newWindow: true })
    await open()
    await menu.getByRole('menuitem', { name: '管理设备…', exact: true }).click()
    await page.getByRole('heading', { name: '设备', exact: true }).waitFor()
    await page.getByRole('button', { name: '关闭设置', exact: true }).click()

    await visit('&device=win')
    await open()
    assert.equal(await remote.getAttribute('aria-checked'), 'true')
    await remote.click()
    assert.equal(await menu.isVisible(), true)
    assert.equal(await page.evaluate(() => document.documentElement.dataset.deviceAction), undefined)
    await local.click()
    assert.deepEqual(await page.evaluate(() => JSON.parse(document.documentElement.dataset.deviceAction)), { local: true })

    await visit('&single-device')
    await open()
    assert.equal(await menu.getByRole('menuitemradio').count(), 1)
    await page.keyboard.press('Escape')
    await page.evaluate(() => { document.documentElement.dataset.additionalDevice = 'true' })
    await open()
    await remote.waitFor()

    await visit('&device-list-failure')
    await open()
    await menu.getByRole('alert').waitFor()
    await page.evaluate(() => { document.documentElement.dataset.deviceListFailure = 'false' })
    await menu.getByRole('menuitem', { name: '刷新状态', exact: true }).click()
    await remote.waitFor()
    await menu.getByRole('alert').waitFor({ state: 'hidden' })

    const longName = '研发工作站用于项目与文档协作'.repeat(6)
    await visit('&device=win&device-name=' + encodeURIComponent(longName))
    assert.equal(await page.locator('.sidebar-remote-device > span:last-child').evaluate(node => node.scrollWidth > node.clientWidth), true)
    await action.focus()
    await page.keyboard.press('Enter')
    await menu.waitFor()
    const name = menu.locator('span[title]').filter({ hasText: longName })
    await name.waitFor()
    assert.equal(await name.evaluate(node => node.scrollWidth > node.clientWidth), true)
    await screenshot('long-name')
    assert.deepEqual(errors, [], '没有页面运行错误')
    console.log(JSON.stringify({ flavor, versions, result: '通过' }))
  } finally {
    await app?.close()
    await server.httpServer.close()
  }
}
