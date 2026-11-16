/**
 * [INPUT]: 生产背景样式、卡片/按钮/输入的真实槽位，以及本机 Chromium。不连接账号或模型。
 * [OUTPUT]: 验证四主题下界面透明度带动各层底色；对话和工具面板使用同一档较实底色（默认 60%、最低 45%），共用无阴影的轻量平面轮廓，页头不叠色；浏览器和终端标签的选中/悬停共用半透明底色，关掉壁纸后恢复原样。
 * [POS]: node apps/web/test/wallpaper-chrome.browser.mjs；截图写临时目录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
const require = createRequire(import.meta.url)
const { createServer } = require('vite')
const { chromium } = require('playwright')
const web = fileURLToPath(new URL('../', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-wallpaper-chrome-'))
const html = `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/src/app/styles.css?direct"><link rel="stylesheet" href="/src/features/workspace/session-workspace.css?direct"><link rel="stylesheet" href="/src/features/workspace/workspace.css?direct"><link rel="stylesheet" href="/src/features/workspace/browser-chrome.css?direct"><link rel="stylesheet" href="/src/features/workspace/terminal.css?direct"><link rel="stylesheet" href="/src/shared/theme/background.css?direct"><style>[data-slot='card']{background:var(--card)}.bg-primary{background:var(--primary);color:var(--primary-foreground)}.bg-background,[data-slot='input'],[data-slot='select-trigger']{background:var(--background)}[aria-current='page']{background:color-mix(in oklab,var(--primary) 10%,var(--background))}tr{background:color-mix(in oklab,var(--muted) 30%,var(--background))}.markstream-react{--code-bg:var(--card);--code-header-bg:var(--muted)}.code-block-container,pre,.stream-diffs-shell,.diffs-container{background:var(--code-bg)}.code-block-header{background:var(--code-header-bg)}.inline-code{background:#f3f4f6}.tok{color:#1d4ed8}</style></head><body><main>
<div data-slot="card" class="bg-card">积分余额</div>
<button data-slot="button" class="bg-primary">保存</button>
<button data-slot="button" class="bg-background border-border">上一页</button>
<button data-slot="button" class="ghost">刷新</button>
<input data-slot="input" class="bg-transparent" value="搜索">
<button data-slot="select-trigger">近 30 天</button>
<nav class="settings-nav"><button aria-current="page" class="bg-primary-text/10">积分</button></nav>
<table><thead data-slot="table-header"><tr class="bg-muted/30"><th>时间</th></tr></thead></table>
<div class="markstream-react"><div class="code-block-container"><div class="code-block-header">Shell</div><pre data-markstream-pre="1"><code>git <span class="tok">ls-files</span></code></pre><div class="stream-diffs-shell"><div class="diffs-container"></div></div></div><code class="inline-code">TODO</code></div>
<div class="capability-search"><input data-slot="input" class="bg-transparent" value="规则"></div>
<section class="app-shell"><div class="session-workspace"><section class="session-workspace-chat"><header data-slot="page-header">对话标题</header><div class="chat-page">对话正文</div></section><div class="workspace-browser"><div data-preview-tabs>
<div class="design-browser-chrome"><div class="design-browser-tabs"><div class="design-browser-tab-list">
<div class="design-browser-tab is-active" data-preview-tab="browser-active"><button class="design-browser-tab-main">about:blank</button><button class="design-browser-tab-close">×</button></div>
<div class="design-browser-tab" data-preview-tab="browser-idle"><button class="design-browser-tab-main">未选中的页面</button></div>
</div></div></div>
<div class="workspace-browser-tabs workspace-terminal-tabs"><div class="design-browser-tab-list">
<div class="design-browser-tab is-active" data-preview-tab="terminal-active"><button class="design-browser-tab-main">zsh 1</button><button class="design-browser-tab-close">×</button></div>
<div class="design-browser-tab" data-preview-tab="terminal-idle"><button class="design-browser-tab-main">zsh 2</button></div>
</div></div></div></div></div></section>
</main></body></html>`
const alpha = color => { const parts = color.match(/[\d.]+/g)?.map(Number) ?? []; return parts.length === 4 ? parts[3] : 1 }
const server = await createServer({ root: web, configFile: join(web, 'vite.config.ts'), cacheDir: join(output, 'vite-cache'), logLevel: 'error', server: { host: '127.0.0.1', port: 0 } })
let browser
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '没有可用的本机 Chromium')
  browser = await chromium.launch({ executablePath, headless: true })
  const page = await browser.newPage({ viewport: { width: 800, height: 720 } })
  await page.route('**/test/wallpaper-chrome.html', route => route.fulfill({ contentType: 'text/html', body: html }))
  await page.route('**/fonts/fonts.css', route => route.fulfill({ contentType: 'text/css', body: '' }))
  await page.goto(new URL('/test/wallpaper-chrome.html', server.resolvedUrls.local[0]).href)
  const read = () => page.evaluate(() => {
    const color = selector => getComputedStyle(document.querySelector(selector)).backgroundColor
    const ink = getComputedStyle(document.querySelector('.tok')).color
    const chat = getComputedStyle(document.querySelector('.session-workspace-chat'))
    return { browserTab: color('[data-preview-tab="browser-active"]'), terminalTab: color('[data-preview-tab="terminal-active"]'), chat: chat.backgroundColor, chatOutline: chat.outlineStyle, chatOutlineColor: chat.outlineColor, chatShadow: chat.boxShadow, chatHeader: color('.session-workspace-chat header'), workspace: color('.workspace-browser'), card: color('[data-slot="card"]'), primary: color('.bg-primary'), field: color('.bg-background'), input: color('[data-slot="input"]'), selected: color('[aria-current="page"]'), header: color('tr'), search: color('.capability-search input'), code: color('pre'), codeHeader: color('.code-block-header'), diffs: color('.diffs-container'), inline: color('.inline-code'), ink }
  })
  for (const theme of ['light', 'dark', 'century-blue', 'textured-gray']) {
    await page.evaluate(theme => {
      document.documentElement.classList.toggle('dark', theme === 'dark' || theme === 'textured-gray')
      if (theme === 'light' || theme === 'dark') document.documentElement.removeAttribute('data-theme')
      else document.documentElement.dataset.theme = theme
    }, theme)
    const plain = await read()
    assert.equal(alpha(plain.card), 1, `${theme}：没有壁纸时卡片是实色`)
    await page.evaluate(() => document.documentElement.setAttribute('data-custom-background', ''))
    const levels = {}
    for (const opacity of [0, 0.25, 1]) {
      await page.evaluate(opacity => document.documentElement.style.setProperty('--theme-background-opacity', String(opacity)), opacity)
      levels[opacity] = await read()
      await page.screenshot({ path: join(output, `${theme}-${opacity}.png`) })
      if (opacity === .25) await page.locator('[data-preview-tabs]').screenshot({ path: join(output, `${theme}-tabs.png`) })
    }
    for (const opacity of [0, .25, 1]) {
      assert.equal(levels[opacity].terminalTab, levels[opacity].browserTab, `${theme}：终端与浏览器的选中标签共用同一种高亮`)
      assert.ok(alpha(levels[opacity].terminalTab) > .05 && alpha(levels[opacity].terminalTab) < .2, `${theme}：终端标签不再铺不透明白色选中块`)
    }
    await page.locator('[data-preview-tab="browser-idle"]').hover()
    const browserHover = await page.locator('[data-preview-tab="browser-idle"]').evaluate(node => getComputedStyle(node).backgroundColor)
    await page.locator('[data-preview-tab="terminal-idle"]').hover()
    const terminalHover = await page.locator('[data-preview-tab="terminal-idle"]').evaluate(node => getComputedStyle(node).backgroundColor)
    assert.equal(terminalHover, browserHover, `${theme}：终端与浏览器的标签悬停效果一致`)
    assert.ok(alpha(terminalHover) < .2, `${theme}：悬停不变回实色浅底`)
    assert.ok(alpha(levels[.25].chat) >= .59 && alpha(levels[.25].chat) <= .61, `${theme}：对话面板保留约六成底色，壁纸不干扰正文`)
    assert.ok(alpha(levels[1].chat) >= .44 && alpha(levels[1].chat) <= .46, `${theme}：滑杆拉满仍至少保留四成半承托`)
    assert.ok(alpha(levels[0].chat) > alpha(levels[.25].chat) && alpha(levels[.25].chat) > alpha(levels[1].chat), `${theme}：对话底色仍跟随滑杆`)
    for (const opacity of [0, .25, 1]) assert.equal(levels[opacity].chat, levels[opacity].workspace, `${theme}：对话和工具面板使用同一档承托，不因切页跳色`)
    assert.equal(levels[.25].chatOutline, 'solid', `${theme}：对话面板保留平面细线轮廓`)
    assert.ok(alpha(levels[.25].chatOutlineColor) > .03 && alpha(levels[.25].chatOutlineColor) <= .08, `${theme}：轮廓不变成实色硬框`)
    assert.equal(levels[.25].chatShadow, 'none', `${theme}：对话面板不叠加阴影`)
    assert.equal(alpha(levels[.25].chatHeader), 0, `${theme}：页头透出同一层对话底色，不重复叠加`)
    assert.ok(alpha(levels[0].card) > .98, `${theme}：滑杆拉到头，卡片回到实色`)
    assert.ok(alpha(levels[1].card) < alpha(levels[.25].card) && alpha(levels[.25].card) < alpha(levels[0].card), `${theme}：卡片跟着滑杆变透`)
    assert.ok(alpha(levels[1].primary) > alpha(levels[1].field) && alpha(levels[1].field) > alpha(levels[1].card), `${theme}：主按钮比描边按钮实，描边按钮比卡片实`)
    assert.ok(alpha(levels[1].primary) > .7 && alpha(levels[1].primary) < .95, `${theme}：主按钮拉满仍明显，但不死死一块`)
    assert.ok(alpha(levels[1].input) > alpha(levels[1].card), `${theme}：输入框比卡片更实`)
    assert.ok(alpha(levels[1].selected) > .05 && alpha(levels[0].selected) > alpha(levels[1].selected), `${theme}：高亮拉满仍看得见，拉低时更深`)
    assert.ok(alpha(levels[1].header) > .05, `${theme}：表头高亮跟着走，不是一块死白`)
    assert.equal(alpha(levels[1].search), 0, `${theme}：菜单搜索仍和列表共底`)
    assert.ok(alpha(levels[0].code) > .98, `${theme}：滑杆拉到头，代码块回到实色`)
    assert.ok(alpha(levels[1].code) < alpha(levels[.25].code) && alpha(levels[.25].code) < alpha(levels[0].code), `${theme}：代码块跟着滑杆变透`)
    assert.ok(alpha(levels[1].code) > alpha(levels[1].card) && alpha(levels[1].code) < .7, `${theme}：代码块比卡片更实，但不是死白`)
    assert.equal(alpha(levels[1].diffs), alpha(levels[1].code), `${theme}：高亮面板和代码块同一层底`)
    assert.ok(alpha(levels[1].codeHeader) < alpha(levels[0].codeHeader), `${theme}：代码标题条跟着变透`)
    assert.notEqual(levels[1].codeHeader, levels[1].code, `${theme}：标题条和代码正文还能分开`)
    assert.ok(alpha(levels[1].inline) < alpha(levels[0].inline) && alpha(levels[1].inline) > .05, `${theme}：行内代码跟着变透，仍看得见`)
    assert.equal(levels[1].ink, levels[0].ink, `${theme}：语法色不跟着变淡`)
    await page.locator('.ghost').hover()
    const ghost = alpha(await page.locator('.ghost').evaluate(node => getComputedStyle(node).backgroundColor))
    assert.ok(ghost > .05 && ghost < .2, `${theme}：普通按钮悬停是高亮，不是实白`)
    await page.evaluate(() => { document.documentElement.removeAttribute('data-custom-background'); document.documentElement.style.removeProperty('--theme-background-opacity') })
    assert.deepEqual(await read(), plain, `${theme}：关闭壁纸后按钮和卡片恢复原主题`)
  }
  console.log(`通过：四主题对话面板使用较实承托与无阴影的平面轮廓，其余控件继续按原比例跟随透明度。截图：${output}`)
} finally {
  await browser?.close()
  await server.close()
}
