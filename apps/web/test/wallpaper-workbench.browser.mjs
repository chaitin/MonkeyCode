/**
 * [INPUT]: 真实会话工具、生产配色与 xterm 显示器、隔离文件及本机 Chromium。
 * [OUTPUT]: 检查四主题桌面 22px 四角及窄窗文件与对话 14px 四角；验证对话和四工具统一加实至六成底色与无阴影的平面圆角轮廓，轮廓不占位且不被不透明内容盖掉、子层不叠底、源码行号不铺实底且横向滚动不穿字、文件抽屉遮挡、画布自选底色与壁纸移除恢复；终端验证真实渲染，不启动 shell。
 * [POS]: node apps/web/test/wallpaper-workbench.browser.mjs；截图写临时目录，不触及账号或用户文件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { chromium } from 'playwright'
import sharp from 'sharp'
import { TERMINAL_PROFILE } from '@monkeyai/protocol'

const root = fileURLToPath(new URL('..', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-wallpaper-workbench-'))
const server = await createServer({ root, configFile: join(root, 'vite.config.ts'), cacheDir: join(output, 'vite-cache'), logLevel: 'error', server: { host: '127.0.0.1', port: 0 } })
const image = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000"><defs><linearGradient id="g" x2="100%" y2="100%"><stop stop-color="#365d40"/><stop offset=".5" stop-color="#90a8b4"/><stop offset="1" stop-color="#dabca1"/></linearGradient></defs><rect width="1600" height="1000" fill="url(#g)"/><circle cx="1130" cy="340" r="220" fill="#bf9ea7"/><path d="M0 700L450 300L850 750L1200 440L1600 620V1000H0Z" fill="#4d7559"/></svg>')).png().toBuffer()
const background = { image: 'data:image/png;base64,' + image.toString('base64'), opacity: 25, blur: 3 }
const labels = { files: '文件', canvas: '画布', browser: '浏览器', terminal: '终端' }
async function checkCorners(page, pane, radius, label) {
  const corners = node => {
    const s = getComputedStyle(node)
    return [s.borderTopLeftRadius, s.borderTopRightRadius, s.borderBottomRightRadius, s.borderBottomLeftRadius]
  }
  for (const frame of [page.locator('.session-workspace-chat'), pane]) {
    assert.deepEqual(await frame.evaluate(corners), Array(4).fill(radius), label + '：四角与工作区统一')
  }
}
const alpha = color => { const numbers = color.match(/[\d.]+/g)?.map(Number) ?? []; return numbers.length === 4 ? numbers[3] : 1 }
let browser
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '没有可用的本机 Chromium')
  browser = await chromium.launch({ executablePath, headless: true })
  console.log('四工具验收截图：' + output)
  for (const theme of ['light', 'dark', 'century-blue', 'textured-gray']) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, reducedMotion: 'reduce' })
    await context.addInitScript(() => localStorage.setItem('monkeyai.prefs', JSON.stringify({ customBackground: null })))
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(new URL('/test/session-controls-preview.html?background&tool-surfaces&scene=design-session&theme=' + theme, server.resolvedUrls.local[0]).href)
    await page.locator('.workbench-pane:not([hidden])').first().waitFor()
    await page.evaluate(async profile => {
      const { TerminalWorkspace } = await import('/src/services/terminal/workspace.ts')
      const { clientTerminals } = await import('/src/services/terminal/index.ts')
      // 仅提供终端入口和空标签数据，不创建进程或建立终端传输。
      TerminalWorkspace.prototype.firstOpen = async () => {}
      TerminalWorkspace.prototype.refresh = async () => {}
      clientTerminals.attach({ request: async () => { throw new Error('视觉夹具不启动终端进程') } }, { httpBase: 'http://127.0.0.1:1', token: 'preview' },
        { version: 1, profile, runtimeInstanceId: crypto.randomUUID(), maxTerminals: 8, maxAttachmentsPerTerminal: 4, maxInputBytes: 16384 })
    }, TERMINAL_PROFILE)
    const plain = {}
    const select = async tool => {
      const current = page.locator('.workbench-pane:not([hidden])').first()
      if (await current.getAttribute('data-tool') !== tool) await current.locator('nav').getByRole('button', { name: labels[tool], exact: true }).click()
      const pane = page.locator('.workbench-pane[data-tool="' + tool + '"]:not([hidden])')
      await pane.waitFor()
      if (tool === 'files') {
        const tree = pane.locator('.files-tree')
        if (!await tree.isVisible()) await pane.locator('.files-tree-toggle').click()
        await pane.locator('.files-tree-row').filter({ hasText: '.gitignore' }).click()
        await page.waitForFunction(() => document.querySelector('.files-reader')?.textContent.includes('.env.local'))
      }
      if (tool === 'terminal') await pane.locator('.workspace-tab-body').evaluate(async host => {
        const { createTerminalDisplay } = await import('/src/features/workspace/terminal-display.ts')
        const { terminalTheme } = await import('/src/features/workspace/TerminalSessionPane.tsx')
        window.wallpaperTerminal?.dispose()
        // 仅隔离运行端；字符显示器、主题函数和全部样式使用产品实现。
        host.innerHTML = '<div class="workspace-terminal-pane"><div class="workspace-terminal"><div class="workspace-terminal-screen"></div></div></div>'
        const display = await createTerminalDisplay({ theme: terminalTheme(document.documentElement.classList.contains('dark'), document.documentElement.hasAttribute('data-custom-background')), input() {}, link() {} })
        display.mount(host.querySelector('.workspace-terminal-screen'))
        await new Promise(resolve => display.terminal.write('工作目录 /workspace\r\n> npm run dev\r\n  服务已就绪\r\n', resolve))
        window.wallpaperTerminal = display
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      })
      return pane
    }
    const read = pane => pane.evaluate(node => {
      const color = selector => { const target = node.querySelector(selector); return target ? getComputedStyle(target).backgroundColor : null }
      const shell = getComputedStyle(node)
      const edge = getComputedStyle(node, '::after')
      const bounds = node.getBoundingClientRect()
      return {
        radius: shell.borderRadius,
        overflow: shell.overflow,
        size: [bounds.width, bounds.height],
        shadow: shell.boxShadow,
        edgeShadow: edge.boxShadow,
        outline: { width: shell.outlineWidth, style: shell.outlineStyle, color: shell.outlineColor, offset: shell.outlineOffset },
        outer: shell.backgroundColor,
        header: color('.workbench-pane-header'),
        content: color('.workbench-pane-content'),
        workspace: color('.workspace-panel'),
        tabBody: color('.workspace-tab-body'),
        surface: color('.design-surface-pane'),
        tree: color('.files-tree'),
        gutter: color('.file-source-gutter'),
        browser: color('.workspace-browser'),
        tabs: color('.design-browser-tabs'),
        nav: color('.design-browser-nav'),
        canvas: color('.design-canvas-viewport'),
        terminal: color('.workspace-terminal'),
        viewport: color('.xterm-viewport'),
        images: [...node.querySelectorAll('.workbench-pane-content,.workspace-panel,.workspace-tab-body,.design-surface-pane,.workspace-browser,.design-browser-chrome,.design-browser-tabs,.design-browser-nav')].map(layer => getComputedStyle(layer).backgroundImage),
      }
    })
    for (const phase of ['plain', 'wallpaper', 'restored']) {
      await page.evaluate(async value => {
        const { usePrefs } = await import('/src/shared/prefs/store.ts')
        usePrefs.setState({ customBackground: value })
      }, phase === 'wallpaper' ? background : null)
      await page.waitForFunction(enabled => document.documentElement.hasAttribute('data-custom-background') === enabled, phase === 'wallpaper')
      if (phase === 'wallpaper') await page.locator('.theme-background > img').evaluate(img => img.decode())
      for (const tool of ['files', 'canvas', 'browser', 'terminal']) {
        const pane = await select(tool)
        await checkCorners(page, pane, '22px', theme + '/' + phase + '/' + labels[tool])
        const colors = await read(pane)
        const dark = await page.locator('html').evaluate(node => node.classList.contains('dark'))
        if (dark) {
          assert.equal(await pane.evaluate(node => getComputedStyle(node).borderTopWidth), '0px', labels[tool] + '无外框')
          assert.equal(colors.outline.style, 'none', labels[tool] + '无外轮廓')
        }
        if (phase === 'plain') plain[tool] = colors
        else if (phase === 'restored') assert.deepEqual(colors, plain[tool], theme + '：关闭壁纸恢复原主题 ' + labels[tool])
        else {
          const chat = await page.locator('.session-workspace-chat').evaluate(node => {
            const css = getComputedStyle(node)
            return { background: css.backgroundColor, shadow: css.boxShadow, outline: { width: css.outlineWidth, style: css.outlineStyle, color: css.outlineColor, offset: css.outlineOffset } }
          })
          assert.equal(colors.outer, chat.background, theme + '：四工具与对话共用同一档承托')
          assert.equal(chat.shadow, 'none', '对话外框不投影')
          assert.ok(alpha(colors.outer) > .59 && alpha(colors.outer) < .61, theme + '：默认底色保留 60%，降低壁纸对正文和文件的干扰')
          assert.equal(colors.radius, plain[tool].radius, '保留原来的外层圆角')
          assert.ok(parseFloat(colors.radius) > 0, '外壳仍为圆角矩形')
          assert.equal(colors.overflow, 'hidden', '内容按外层圆角裁切')
          assert.deepEqual(colors.size, plain[tool].size, '轮廓不挤压内容或改变面板尺寸')
          assert.equal(colors.shadow, 'none', '工具外框不投影')
          assert.equal(colors.edgeShadow, 'none', '工具不再另叠模糊内阴影')
          if (!dark) assert.deepEqual(colors.outline, chat.outline, '浅色壁纸保留统一轮廓')
          assert.equal(chat.outline.width, '1px', '对话保留一像素细轮廓')
          assert.equal(chat.outline.style, 'solid')
          assert.equal(chat.outline.offset, '-1px', '轮廓向内收，不占间隙')
          assert.ok(alpha(chat.outline.color) > .03 && alpha(chat.outline.color) <= .08, '轮廓保持低透明度')
          assert.equal(alpha(colors.header), 0, '面板页头不重复铺底')
          for (const key of ['content', 'workspace', 'tabBody', 'surface', 'tree', 'gutter', 'browser', 'tabs', 'nav', 'canvas', 'terminal', 'viewport']) if (colors[key] !== null) assert.equal(alpha(colors[key]), 0, theme + '：内部 ' + key + ' 不重复叠底')
          assert.ok(colors.images.every(image => image === 'none'), '全部内容容器均不再铺渐变或纹理底，画布点阵除外')
          if (tool === 'files') {
            const gutter = pane.locator('.file-source-gutter')
            const source = pane.locator('.file-source-code > .file-panel-source')
            const scroll = pane.locator('.file-source-scroll')
            // 只拉宽真实正文以触发横向滚动，保留产品组件、行号与滚动处理。
            await source.evaluate(node => { node.style.minWidth = '1600px' })
            try {
              const initial = await gutter.boundingBox()
              const before = await gutter.screenshot({ animations: 'disabled' })
              await scroll.evaluate(node => { node.scrollLeft = 96 })
              await page.waitForFunction(() => {
                const node = document.querySelector('.workbench-pane:not([hidden]) .file-source-scroll')
                return node.scrollLeft > 0 && parseFloat(node.style.getPropertyValue('--file-source-scroll-left')) === node.scrollLeft
              })
              assert.equal((await gutter.boundingBox()).x, initial.x, '横向滚动时行号仍固定在原位')
              const after = await gutter.screenshot({ animations: 'disabled' })
              const pixels = await Promise.all([before, after].map(image => sharp(image).ensureAlpha().raw().toBuffer()))
              assert.equal(pixels[0].equals(pixels[1]), true, '行号区透明后，横向滚动的代码也不能穿到行号下方')
            } finally {
              await source.evaluate(node => node.style.removeProperty('min-width'))
              await scroll.evaluate(node => { node.scrollLeft = 0 })
            }
            const bounds = await pane.boundingBox()
            await page.setViewportSize({ width: 760, height: 900 })
            const narrow = pane.locator('.files-workspace[data-narrow="true"]')
            await narrow.waitFor()
            await checkCorners(page, pane, '14px', theme + '/窄窗文件')
            if (!await pane.locator('.files-tree').isVisible()) await pane.locator('.files-tree-toggle').click()
            await pane.locator('.files-tree').waitFor({ state: 'visible' })
            assert.equal(alpha(await pane.locator('.files-tree').evaluate(node => getComputedStyle(node).backgroundColor)), 1, '窄屏覆盖正文的目录必须阻断后方文字')
            await page.screenshot({ path: join(output, theme + '-files-narrow.png'), animations: 'disabled' })
            await page.setViewportSize({ width: 1440, height: 960 })
            await page.waitForFunction(width => Math.abs(document.querySelector('.workbench-pane:not([hidden])').getBoundingClientRect().width - width) < 2, bounds.width)
          }
          if (tool === 'canvas') {
            const viewport = pane.locator('.design-canvas-viewport')
            assert.notEqual(await viewport.evaluate(node => getComputedStyle(node).backgroundImage), 'none', '默认点阵保留')
            await viewport.evaluate(node => node.style.setProperty('--canvas-bg', '#8aa5c2'))
            assert.equal(await viewport.evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(138, 165, 194)', '用户自选画布底色优先')
            const bounds = await pane.boundingBox()
            const clip = { x: Math.floor(bounds.x), y: Math.floor(bounds.y + bounds.height - 32), width: 32, height: 32 }
            const withEdge = await page.screenshot({ clip, animations: 'disabled' })
            const hideEdge = await page.addStyleTag({ content: dark ? '.workbench-pane { outline: 1px solid white !important; outline-offset: -1px; }' : '.workbench-pane { outline: none !important; }' })
            let withoutEdge
            try { withoutEdge = await page.screenshot({ clip, animations: 'disabled' }) }
            finally { await hideEdge.evaluate(node => node.remove()) }
            const actual = await sharp(withEdge).ensureAlpha().raw().toBuffer()
            const reference = await sharp(withoutEdge).ensureAlpha().raw().toBuffer()
            assert.ok(actual.some((value, index) => Math.abs(value - reference[index]) > 2), '切换描边后画布圆角的实际像素发生变化')
            await viewport.evaluate(node => node.style.removeProperty('--canvas-bg'))
          }
          if (tool === 'browser') {
            const address = pane.locator('.design-browser-address')
            await address.fill('https://example.invalid/workspace')
            assert.equal(await address.inputValue(), 'https://example.invalid/workspace', '地址栏仍可输入')
            const field = alpha(await address.evaluate(node => getComputedStyle(node).backgroundColor))
            assert.ok(field > .05 && field < .2, '地址框有轻量高亮，不铺不透明白底')
            await address.blur()
          }
          if (tool === 'terminal') {
            const rendered = await page.evaluate(() => ({
              background: window.wallpaperTerminal.terminal._core._themeService.colors.background,
              line: window.wallpaperTerminal.terminal.buffer.active.getLine(0).translateToString(true),
            }))
            assert.equal(rendered.background.rgba & 255, 0, '真实 xterm 解析结果必须透明，不能只检查 options 字符串')
            assert.ok(rendered.line.includes('工作目录'), '字符由真实终端渲染器解析')
          }
          await page.screenshot({ path: join(output, theme + '-' + tool + '.png'), animations: 'disabled' })
        }
      }
    }
    assert.deepEqual(errors, [], theme + '：页面无运行错误')
    await context.close()
    console.log('通过：' + theme + ' 四工具、移除恢复及窄屏文件树')
  }
} finally {
  await browser?.close()
  await server.close()
}
