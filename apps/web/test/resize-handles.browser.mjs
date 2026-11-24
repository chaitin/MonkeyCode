/**
 * [INPUT]: 真实会话、侧栏和工作台组件、生产压缩样式及本机 Electron 现代版/22。
 * [OUTPUT]: 验证四主题及跟随系统深浅色、改窗和缩放下的侧栏手柄、局部预览实时调宽且无宽度过渡、松手交接与收起悬停；核对对话四边停靠、工作台手柄及兼容前后设置下拉悬停色。
 * [POS]: node apps/web/test/resize-handles.browser.mjs；截图和兼容构建写临时目录，不连接真实账号，不代替 Win7 真机验收。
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
const output = mkdtempSync(join(tmpdir(), 'monkeyai-resize-handles-'))
const outDir = join(output, 'dist-win7')
const entry = join(root, 'test/session-controls-preview.ts')
const config = { root, configFile: join(root, 'vite.config.ts'), mode: 'win7', logLevel: 'error' }
const themes = [
  { theme: 'light', colorScheme: 'light' },
  { theme: 'dark', colorScheme: 'dark' },
  { theme: 'century-blue', colorScheme: 'light' },
  { theme: 'textured-gray', colorScheme: 'dark' },
  { theme: 'system', colorScheme: 'light' },
  { theme: 'system', colorScheme: 'dark' },
]
const sizes = [{ width: 1440, height: 1000, zoom: 1 }, { width: 1280, height: 900, zoom: 1.25 }]
const reports = []
const hoverColors = new Map()
console.log(`拖动手柄验收记录：${output}`)
// 现代版先验证原始压缩产物，旧版再验证同一产物的 Chromium 108 兼容转换。
await build({ ...config, plugins: [{
  name: 'resize-handles-preview',
  transform(code, id) { if (id === entry) return `import '../src/app/legacy';\n${code}` },
}], build: { outDir, cssCodeSplit: false, reportCompressedSize: false, rollupOptions: { input: join(root, 'test/session-controls-preview.html') } } })

async function geometry(locator) {
  return locator.evaluate(node => {
    const rect = node.getBoundingClientRect()
    const css = getComputedStyle(node, '::after')
    const matrix = new DOMMatrixReadOnly(css.transform === 'none' ? undefined : css.transform)
    const width = parseFloat(css.width), height = parseFloat(css.height)
    return {
      rect: rect.toJSON(),
      x: rect.left + node.clientLeft + parseFloat(css.left) + width / 2 + matrix.m41,
      y: rect.top + node.clientTop + parseFloat(css.top) + height / 2 + matrix.m42,
      width, height, opacity: Number(css.opacity), color: css.backgroundColor,
      background: getComputedStyle(node).backgroundColor,
      gap: parseFloat(getComputedStyle(node).getPropertyValue('--workspace-side-gap')),
      // 与手柄在同一帧读取，避免收起动画期间跨两次查询得到不同的边界。
      sidebarEdge: node.dataset.slot === 'sidebar-rail' ? node.parentElement.getBoundingClientRect().right - parseFloat(getComputedStyle(node.parentElement).borderRightWidth) : null,
    }
  })
}

function near(actual, expected, message) {
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) < 1, `${message}：${actual} ≠ ${expected}`)
}

async function centered(locator, horizontal = false) {
  const value = await geometry(locator)
  near(value.y, value.rect.y + value.rect.height / 2, '手柄垂直居中')
  if (value.sidebarEdge === null) near(value.x, value.rect.x + value.rect.width / 2, '手柄水平居中')
  else {
    // 绝对定位参照父级内边缘；悬停浮层有独立的 1px 右边框。
    near(value.x, value.sidebarEdge + value.gap / 2, '侧栏手柄位于两栏间隙正中')
    assert.equal(value.background, 'rgba(0, 0, 0, 0)', '透明拖动热区不能铺成通高色条')
  }
  near(value.width, horizontal ? 32 : 4, '短手柄宽度')
  near(value.height, horizontal ? 4 : 32, '短手柄高度')
  assert.notEqual(value.color, 'rgba(0, 0, 0, 0)', '手柄保留主题颜色')
  return value
}

async function visibleGrip(locator, horizontal = false) {
  await locator.hover()
  await locator.page().waitForFunction(node => Number(getComputedStyle(node, '::after').opacity) === 1, await locator.elementHandle())
  return centered(locator, horizontal)
}

async function menuChoice(page, role, name) {
  await page.locator('.session-page-header .workbench-tool-button').click()
  await page.getByRole(role, { name, exact: true }).click()
  await page.locator('.session-page-header .workbench-tool-button[aria-expanded="false"]').waitFor()
}

for (const flavor of ['desktop', 'desktop-win7']) {
  if (flavor === 'desktop-win7') await buildWin7Css(outDir, { reportFile: join(output, 'win7-css.json'), pages: ['test/session-controls-preview.html'] })
  const server = await preview({ ...config, build: { outDir }, preview: { host: '127.0.0.1', port: 0 } })
  const url = server.resolvedUrls.local[0]
  const main = join(output, `${flavor}.cjs`)
  writeFileSync(main, `const { app, BrowserWindow } = require('electron');
app.setPath('userData', ${JSON.stringify(join(output, flavor + '-profile'))});
app.whenReady().then(() => {
  app.dock?.hide();
  new BrowserWindow({ show: false, width: 1440, height: 1000, useContentSize: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } }).loadURL('about:blank');
});`)
  const load = createRequire(new URL(`../../${flavor}/package.json`, import.meta.url))
  let app, page, name = flavor
  try {
    app = await _electron.launch({ executablePath: load('electron'), args: [main], env: electronEnvironment(), timeout: 30000 })
    page = await app.firstWindow()
    page.setDefaultTimeout(15000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/*', route => /^https?:/.test(route.request().url()) && !route.request().url().startsWith(url) ? route.abort() : route.continue())
    const versions = await app.evaluate(() => ({ electron: process.versions.electron, chrome: process.versions.chrome }))
    const screenshot = async suffix => {
      const data = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'))
      writeFileSync(join(output, `${name}-${suffix}.png`), Buffer.from(data, 'base64'))
    }
    for (const { theme, colorScheme } of themes) {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
      await page.goto(url)
      await page.evaluate(() => localStorage.clear())
      for (const size of sizes) {
        name = `${flavor}-${theme}-${colorScheme}-${size.width}-${size.zoom}`
        await app.evaluate(({ BrowserWindow }, size) => {
          const win = BrowserWindow.getAllWindows()[0]
          win.setContentSize(size.width, size.height)
          win.webContents.setZoomFactor(size.zoom)
        }, size)
        // 每个尺寸从独立布局开始，避免上一轮已打开的工具被当成关闭态再次切换。
        await page.evaluate(() => localStorage.clear())
        await page.goto(new URL(`test/session-controls-preview.html?scene=session&idle&background&sidebar&theme=${theme}`, url).href)
        const sidebar = page.locator('.app-sidebar[data-slot="sidebar-container"]')
        const rail = sidebar.locator('[data-slot="sidebar-rail"]')
        await rail.waitFor()
        await page.waitForFunction(dark => document.documentElement.classList.contains('dark') === dark, colorScheme === 'dark')
        await page.mouse.move(900, 100)
        const initial = await centered(rail)
        assert.equal(initial.opacity, 0, '未悬停时隐藏短手柄')
        await visibleGrip(rail)
        await screenshot('sidebar')

        // 从短手柄实际拖动；拖动中即使离开原热区，居中短条也必须保持可见。
        const point = await geometry(rail)
        const originalWidth = (await sidebar.boundingBox()).width
        const storedWidth = await sidebar.evaluate(node => node.closest('[data-slot="sidebar-wrapper"]').style.getPropertyValue('--sidebar-width'))
        await page.emulateMedia({ colorScheme, reducedMotion: 'no-preference' })
        await page.mouse.move(point.x, point.y)
        await page.mouse.down()
        await page.mouse.move(point.x + 32, point.y, { steps: 6 })
        await page.waitForFunction(() => document.querySelector('[data-slot="sidebar"][data-resizing]'))
        assert.equal((await centered(rail)).opacity, 1, '拖动中保持显示')
        await page.waitForFunction(expected => Math.abs(document.querySelector('.app-sidebar').getBoundingClientRect().width - expected) < 1, originalWidth + 32)
        const preview = await sidebar.evaluate(node => ({
          transition: getComputedStyle(node).transitionProperty,
          localWidth: node.closest('[data-slot="sidebar"]').style.getPropertyValue('--sidebar-width'),
          storedWidth: node.closest('[data-slot="sidebar-wrapper"]').style.getPropertyValue('--sidebar-width'),
        }))
        assert.equal(preview.transition, 'none', '正常动效模式下拖动也不做宽度过渡')
        assert.notEqual(preview.localWidth, '', '拖动在侧栏子树预览宽度')
        assert.equal(preview.storedWidth, storedWidth, '主区不继承逐帧变化的侧栏宽度变量')
        await page.mouse.up()
        await page.waitForFunction(() => !document.querySelector('[data-slot="sidebar"][data-resizing]'))
        const resizedWidth = (await sidebar.boundingBox()).width
        assert.ok(resizedWidth > originalWidth + 20, '真实指针能够调宽侧栏')
        assert.equal(await sidebar.evaluate(node => node.closest('[data-slot="sidebar"]').style.getPropertyValue('--sidebar-width')), '', '松手移除局部预览')
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' })

        await sidebar.locator('[data-slot="sidebar-trigger"]').click()
        await page.mouse.move(900, 100)
        await page.waitForFunction(() => {
          const group = document.querySelector('[data-slot="sidebar"][data-layout-collapsible="icon"]')
          return group && group.querySelector('[data-slot="sidebar-container"]').getBoundingClientRect().width === group.querySelector('[data-slot="sidebar-gap"]').getBoundingClientRect().width
        })
        await centered(rail)
        await sidebar.locator('.sidebar-brand').hover({ position: { x: 3, y: 4 } })
        assert.equal(await sidebar.locator('.sidebar-compact-expand').isVisible(), true, '悬停不展开')
        await sidebar.locator('.sidebar-compact-expand').click()
        await page.waitForFunction(width => Math.abs(document.querySelector('.app-sidebar').getBoundingClientRect().width - width) < 1, resizedWidth)
        await visibleGrip(rail)
        await screenshot('expanded-sidebar')
        // 两个面板并排时依然可以拖宽。
        const hoverPoint = await geometry(rail)
        await page.mouse.move(hoverPoint.x, hoverPoint.y)
        await page.mouse.down()
        await page.mouse.move(hoverPoint.x + 20, hoverPoint.y, { steps: 5 })
        await page.mouse.up()
        await page.waitForFunction(() => document.querySelector('[data-slot="sidebar"][data-state="expanded"]'))
        await centered(rail)

        for (const tool of ['文件', '浏览器']) await menuChoice(page, 'menuitemcheckbox', tool)
        const dock = page.locator('.workspace-chat-dock-handle')
        const chatRail = page.locator('.workspace-chat-resize-handle')
        for (const [key, horizontal] of [['ArrowLeft', false], ['ArrowRight', false], ['ArrowUp', true], ['ArrowDown', true]]) {
          await dock.focus()
          await page.keyboard.press(key)
          await visibleGrip(chatRail, horizontal)
        }
        await dock.focus()
        await page.keyboard.press('ArrowRight')
        for (const [layout, selector, horizontal] of [
          ['左右排列', '.workbench-resize.is-columns', false],
          ['上下排列', '.workbench-resize.is-rows', true],
        ]) {
          await menuChoice(page, 'menuitemradio', layout)
          const handle = page.locator(selector).first()
          await visibleGrip(handle, horizontal)
          const before = Number(await handle.getAttribute('aria-valuenow'))
          await handle.focus()
          await page.keyboard.press(horizontal ? 'ArrowDown' : 'ArrowRight')
          assert.notEqual(Number(await handle.getAttribute('aria-valuenow')), before, '工作台缩放仍可用')
          await centered(handle, horizontal)
        }
        await screenshot('workspace')
        // 核对为解除兼容构建阻断而移动到根主题的设置悬停色，视觉上与原混色相同。
        const palette = await page.evaluate(async () => {
          const root = document.documentElement
          const hadSettings = root.hasAttribute('data-settings-open')
          const probe = document.createElement('div')
          probe.className = 'settings-dialog'
          probe.dataset.slot = 'dialog-content'
          probe.hidden = true
          const button = document.createElement('button')
          button.dataset.slot = 'select-trigger'
          button.dataset.popupOpen = ''
          probe.append(button)
          document.body.append(probe)
          root.setAttribute('data-settings-open', '')
          try {
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
            const canvas = document.createElement('canvas')
            canvas.width = canvas.height = 1
            const context = canvas.getContext('2d')
            const pixel = color => {
              context.clearRect(0, 0, 1, 1)
              context.fillStyle = color
              context.fillRect(0, 0, 1, 1)
              return [...context.getImageData(0, 0, 1, 1).data]
            }
            const color = getComputedStyle(button).backgroundColor
            let expected = color
            if (CSS.supports('color', 'color-mix(in oklab, black, white)')) {
              const changed = []
              const restoreOriginal = rules => {
                for (const rule of rules) {
                  if (rule.cssRules) restoreOriginal(rule.cssRules)
                  if (rule.style?.getPropertyValue('background') === 'var(--settings-control-hover)') {
                    changed.push(rule.style)
                    rule.style.setProperty('background', 'color-mix(in oklab, var(--foreground) 6%, var(--settings-control))')
                  }
                }
              }
              try {
                for (const sheet of document.styleSheets) restoreOriginal(sheet.cssRules)
                expected = getComputedStyle(button).backgroundColor
              } finally {
                for (const style of changed) style.setProperty('background', 'var(--settings-control-hover)')
              }
            }
            return { color, actual: pixel(color), expected: pixel(expected) }
          } finally {
            probe.remove()
            if (!hadSettings) root.removeAttribute('data-settings-open')
          }
        })
        const colorKey = theme + '-' + colorScheme
        const expected = flavor === 'desktop' ? palette.expected : hoverColors.get(colorKey)
        assert.equal(palette.actual[3], 255, '设置悬停浅底保持不透明')
        assert.ok(palette.actual.every((value, index) => Math.abs(value - expected[index]) <= 1), '根主题悬停色与原颜色及现代版保持一致')
        if (flavor === 'desktop') hoverColors.set(colorKey, palette.actual)
        reports.push({ flavor, theme, colorScheme, ...size, versions, settingsHover: palette.color, result: 'passed' })
        console.log(JSON.stringify(reports.at(-1)))
      }
    }
    assert.deepEqual(errors, [], '页面无运行错误')
  } catch (error) {
    if (page) {
      const data = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64')).catch(() => null)
      if (data) writeFileSync(join(output, name + '-failure.png'), Buffer.from(data, 'base64'))
    }
    throw new Error(`${name}：${error.message}；验收记录：${output}`, { cause: error })
  } finally {
    await app?.close()
    await new Promise(resolve => server.httpServer.close(resolve))
  }
}
writeFileSync(join(output, 'report.json'), JSON.stringify(reports, null, 2))
console.log(JSON.stringify({ checks: reports.length, output, result: 'passed' }))
