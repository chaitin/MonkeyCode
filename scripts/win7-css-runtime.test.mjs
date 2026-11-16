/**
 * [INPUT]: 依赖实际自定义主题色契约、专家头像与侧栏提醒源码、CSS 转换器、颜色适配器与隔离 DOM。
 * [OUTPUT]: 验证动态主题色、明暗壁纸透明度与前景高亮、悬停及卡片和代码块分层纸色依赖、根级联与别名继承、预设恢复、独立浏览器脚本、专家头像和侧栏提醒兼容与共享输入框行高回退。
 * [POS]: Win7 颜色兼容回归；读取实际壁纸与专家头像样式，不读取用户偏好，未知赋值仍拒绝。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import postcss from 'postcss'
import { converter } from 'culori'
import { customAccentVars } from '../apps/web/src/shared/theme/custom-accent.ts'
import { transformWin7Css } from './win7-css-transform.mjs'
import { analyzeStylesheets } from './win7-css.mjs'
import { bundleRuntimeColors } from './build-win7-css.mjs'
import { assertRuntimeColorAssignments, CUSTOM_ACCENT_VARIABLES, RUNTIME_COLOR_DEFAULTS, RUNTIME_COLOR_VARIABLES, installRuntimeColors, renderRuntimeColors } from './win7-css-runtime.mjs'

const { JSDOM } = createRequire(new URL('../apps/web/package.json', import.meta.url))('jsdom')
const rgb = converter('rgb')
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 0.00001, `${actual} != ${expected}`)
const palette = `
  :root{--primary:red;--alias:var(--primary);--surface:white}
  .dark{--primary:blue;--surface:black}
  :root[data-theme=custom-paper]{--surface:#cccccc}
  .sample{background:color-mix(in srgb,var(--alias),var(--surface))}
`
function wallpaperFixture() {
  const selectors = ['html[data-custom-background]', 'html:root[data-custom-background]', 'html:root[data-custom-background] .conversation-composer .composer-send:disabled']
  const rules = []
  postcss.parse(readFileSync(new URL('../apps/web/src/shared/theme/background.css', import.meta.url), 'utf8')).walkRules(rule => {
    if (selectors.includes(rule.selector)) rules.push(rule)
  })
  assert.deepEqual(rules.map(rule => rule.selector), selectors)
  return transformWin7Css(`
    :root{--primary:red;--primary-hover:maroon;--background:white;--foreground:black;--card:white;--muted:#eee;--sidebar:#ccc;--sidebar-foreground:black;--sidebar-accent:#eee;--emboss-paper:#ddd}
    .dark{--primary:blue;--primary-hover:navy;--background:black;--foreground:white;--card:#111;--muted:#222;--sidebar:#222;--sidebar-foreground:white;--sidebar-accent:#333}
    [data-accent=green]{--primary:lime}
    .dark[data-accent=green],.dark [data-accent=green]{--primary:green}
    :root[data-theme=paper]{--background:#ccc;--sidebar-foreground:#666;--sidebar-accent:white}
    .sample{background:color-mix(in srgb,var(--sidebar-accent),transparent)}
    ${rules.map(rule => rule.toString()).join('\n')}
  `, { runtimeVariables: ['--primary', '--theme-background-opacity'], runtimeDefaults: RUNTIME_COLOR_DEFAULTS })
}
function colorAt(css, selector, property) {
  let value
  postcss.parse(css).walkRules(rule => {
    if (rule.selector === selector) rule.walkDecls(property, decl => { value = decl.value })
  })
  assert.ok(value, `${selector} must provide ${property}`)
  return rgb(value)
}

test('自定义主题色适配白名单与实际写入契约一致，其余动态赋值仍拒绝', () => {
  assert.deepEqual(Object.keys(customAccentVars('#336699', false)).sort(), [...CUSTOM_ACCENT_VARIABLES].sort())
  const file = 'apps/web/src/shared/theme/custom-accent.ts'
  const source = readFileSync(new URL('../' + file, import.meta.url), 'utf8')
  const referenced = new Set([...CUSTOM_ACCENT_VARIABLES, '--background'])
  assert.doesNotThrow(() => assertRuntimeColorAssignments([{file, source}], referenced))
  assert.throws(() => assertRuntimeColorAssignments([{file: 'other.ts', source: "style.setProperty('--primary', 'red')"}], referenced), /must be adapted explicitly/)
  assert.throws(() => assertRuntimeColorAssignments([{file, source: "({'--background': 'red'})"}], referenced), /must be adapted explicitly/)
  assert.throws(() => transformWin7Css(':root{--w7-runtime-primary:red}', {runtimeVariables: ['--primary']}), /Reserved runtime color variable/)
})

test('默认专家头像的实际局部配色通过兼容构建校验与转换', () => {
  const component = 'apps/web/src/features/settings/ExpertAvatarFallback.tsx'
  const file = 'apps/web/src/features/settings/expert-avatar-fallback.css'
  const source = readFileSync(new URL('../' + component, import.meta.url), 'utf8')
  const css = ':root{--background:white;--muted:#eee}.dark{--background:#111;--muted:#222}\n'
    + readFileSync(new URL('../' + file, import.meta.url), 'utf8')
  const scan = analyzeStylesheets([{ file, css }])
  const referenced = new Set(scan.findings.flatMap(finding => finding.variables ?? []))
  assert.doesNotThrow(() => assertRuntimeColorAssignments([{ file: component, source }], referenced))
  const result = transformWin7Css(css, { file, runtimeVariables: RUNTIME_COLOR_VARIABLES, runtimeDefaults: RUNTIME_COLOR_DEFAULTS })
  const after = analyzeStylesheets([{ file, css: result.css }])
  assert.deepEqual(after.errors, [])
  assert.equal(after.summary.total, 0)
})

test('侧栏提醒的实际样式通过 Win7 转换，不要求预先求出继承色', () => {
  const file = 'apps/web/src/app/shell/sidebar-sessions.css'
  const css = ':root{--sidebar-foreground:black;--muted-foreground:gray}\n'
    + readFileSync(new URL('../' + file, import.meta.url), 'utf8')
  const result = transformWin7Css(css, { file })
  const after = analyzeStylesheets([{ file, css: result.css }])
  assert.deepEqual(after.errors, [])
  assert.equal(after.summary.total, 0)
})

test('动态颜色覆盖根上的命名主题，继承的别名不被深色子树重新解释', () => {
  const result = transformWin7Css(palette, { runtimeVariables: ['--primary'] })
  const id = Object.keys(result.report.mixes)[0]
  for (const value of ['#ff0000', '#00ff00', '#336699']) {
    const css = renderRuntimeColors(result.runtime, {'--primary': value})
    const primary = rgb(value)
    for (const [selector, background] of [
      [':root[data-win7-colors-active]', 1],
      [':root[data-win7-colors-active].dark', 0],
      [':root[data-win7-colors-active][data-theme=custom-paper]', .8],
      [':root[data-win7-colors-active].dark[data-theme=custom-paper]', .8],
      [':where(:root[data-win7-colors-active]) .dark', 0],
      [':where(:root[data-win7-colors-active]:not(.dark)[data-theme=custom-paper]) .dark', 0],
    ]) {
      const actual = colorAt(css, selector, id)
      for (const channel of ['r', 'g', 'b']) close(actual[channel], (primary[channel] + background) / 2)
    }
    assert.equal(analyzeStylesheets([{file: 'runtime.css', css}]).summary.total, 0)
  }
})

test('实际壁纸表达式跟随透明度，自定义色与预设色均有运行时规则', () => {
  const result = wallpaperFixture()
  const entries = Object.entries(result.report.mixes)
  const find = predicate => {
    const entry = entries.find(([, expression]) => predicate(expression))
    assert.ok(entry)
    return entry[0]
  }
  const panel = find(expression => expression.startsWith('color-mix(in oklab, var(--background) calc((1 - var(--theme-background-opacity, 0))'))
  const send = find(expression => expression.includes('var(--primary) 22%'))
  const highlight = find(expression => expression.includes('var(--foreground) calc((.07 +'))
  const sidebar = find(expression => expression.includes('var(--sidebar-accent)'))
  const control = find(expression => expression.includes('var(--primary) calc(var(--theme-control-alpha)'))
  const hover = find(expression => expression.includes('var(--primary-hover)'))
  const surface = find(expression => expression.includes('var(--background) calc(var(--theme-surface-alpha)'))
  const card = find(expression => expression.includes('var(--card) calc(var(--theme-card-alpha)'))
  const markdown = find(expression => expression.includes('var(--card) calc(var(--theme-markdown-alpha)'))
  const markdownHeader = find(expression => expression.includes('var(--muted) calc(var(--theme-markdown-alpha)'))
  close(colorAt(result.css, ':root', sidebar).alpha, .5)
  for (const theme of ['', '[data-theme=paper]']) {
    for (const dark of ['', '.dark']) {
      const selector = `:root${dark}${theme}[data-custom-background]`
      close(colorAt(result.css, selector, highlight).alpha, .13)
      close(colorAt(result.css, selector, sidebar).alpha, .065)
    }
  }
  for (const opacity of [0, .25, 1]) {
    const css = renderRuntimeColors(result.runtime, {'--primary': '#336699', '--theme-background-opacity': String(opacity)})
    for (const accent of ['', '[data-accent=green]']) {
      for (const theme of ['', '[data-theme=paper]']) {
        for (const dark of ['', '.dark']) {
          const selector = `:root[data-win7-colors-active]${dark}${accent}${theme}[data-custom-background]`
          close(colorAt(css, selector, panel).alpha, 1 - opacity)
          close(colorAt(css, selector, send).alpha, .22 + .78 * (1 - opacity * .55))
          close(colorAt(css, selector, highlight).alpha, .07 + (1 - opacity) * .06)
          close(colorAt(css, selector, highlight).r, dark ? 1 : 0)
          close(colorAt(css, selector, sidebar).alpha, (.07 + (1 - opacity) * .06) / 2)
          close(colorAt(css, selector, control).alpha, Math.max(.72, 1 - opacity * .28))
          close(colorAt(css, selector, hover).alpha, Math.max(.72, 1 - opacity * .28))
          close(colorAt(css, selector, card).alpha, Math.max(.28, 1 - opacity * 1.8))
          close(colorAt(css, selector, markdown).alpha, Math.max(.42, 1 - opacity * 1.4))
          close(colorAt(css, selector, markdown).r, dark ? 17 / 255 : 1)
          close(colorAt(css, selector, markdownHeader).alpha, Math.max(.42, 1 - opacity * 1.4))
          close(colorAt(css, selector, markdownHeader).r, dark ? 34 / 255 : 238 / 255)
          const actual = colorAt(css, selector, surface)
          close(actual.alpha, Math.max(.45, 1 - opacity * 1.6))
          close(actual.r, theme ? .8 : dark ? 0 : 1)
        }
      }
    }
    assert.equal(analyzeStylesheets([{file: 'wallpaper.css', css}]).summary.total, 0)
  }
  assert.throws(() => transformWin7Css(':root{--theme-background-opacity:.5}', {runtimeVariables: ['--theme-background-opacity'], runtimeDefaults: RUNTIME_COLOR_DEFAULTS}), /undefined registered variable/)
})

test('预设主题启用壁纸后重算颜色，移除壁纸恢复静态样式，自定义色可用透明度默认值', async () => {
  const dom = new JSDOM('<html data-accent="blue" style="--primary:#336699"><head></head><body></body></html>')
  const { document } = dom.window
  const root = document.documentElement
  const result = wallpaperFixture()
  const dispose = installRuntimeColors(result.runtime, document)
  const style = document.querySelector('[data-win7-runtime-colors]')
  const flush = () => new Promise(resolve => dom.window.setTimeout(resolve, 0))
  try {
    assert.equal(style.textContent, '')
    root.setAttribute('data-custom-background', '')
    for (const opacity of [0, .3, 1]) {
      root.style.setProperty('--theme-background-opacity', String(opacity))
      await flush()
      assert.equal(style.textContent, renderRuntimeColors(result.runtime, {'--primary': '#336699', '--theme-background-opacity': String(opacity)}))
      assert.equal(root.hasAttribute('data-win7-colors-active'), true)
    }
    root.removeAttribute('data-custom-background')
    root.style.removeProperty('--theme-background-opacity')
    await flush()
    assert.equal(style.textContent, '')
    assert.equal(root.hasAttribute('data-win7-colors-active'), false)
    root.dataset.accent = 'custom'
    await flush()
    assert.equal(style.textContent, renderRuntimeColors(result.runtime, {'--primary': '#336699', '--theme-background-opacity': '0'}))
  } finally { dispose(); dom.window.close() }
})

test('运行时监听换色，切回预设清除覆盖，卸载后不再写入', async () => {
  const dom = new JSDOM('<html><head></head><body></body></html>')
  const { document } = dom.window
  const root = document.documentElement
  const result = transformWin7Css(palette, { runtimeVariables: ['--primary'] })
  const dispose = installRuntimeColors(result.runtime, document)
  const style = document.querySelector('[data-win7-runtime-colors]')
  const flush = () => new Promise(resolve => dom.window.setTimeout(resolve, 0))
  try {
    assert.equal(style.textContent, '')
    root.style.setProperty('--primary', '#ff0000'); root.dataset.accent = 'custom'
    await flush()
    assert.equal(style.textContent, renderRuntimeColors(result.runtime, {'--primary': '#ff0000'}))
    root.style.setProperty('--primary', '#00ff00')
    await flush()
    assert.equal(style.textContent, renderRuntimeColors(result.runtime, {'--primary': '#00ff00'}))
    root.dataset.accent = 'blue'; root.style.removeProperty('--primary')
    await flush()
    assert.equal(style.textContent, '')
    root.dataset.accent = 'custom'; root.style.setProperty('--primary', '#336699')
    await flush()
    assert.equal(style.textContent, renderRuntimeColors(result.runtime, {'--primary': '#336699'}))
    dispose()
    root.style.setProperty('--primary', '#ff0000')
    await flush()
    assert.equal(document.querySelector('[data-win7-runtime-colors]'), null)
  } finally { dispose(); dom.window.close() }
})

test('兼容颜色脚本可独立打包，并在没有 Node 模块的页面中响应自定义色', async () => {
  const result = transformWin7Css(palette, { runtimeVariables: ['--primary'] })
  const code = await bundleRuntimeColors(result.runtime)
  const dom = new JSDOM('<html data-accent="custom" style="--primary:#336699"><head></head><body></body></html>', {runScripts: 'outside-only'})
  try {
    dom.window.eval(code)
    const style = dom.window.document.querySelector('[data-win7-runtime-colors]')
    assert.ok(style)
    assert.equal(style.textContent, renderRuntimeColors(result.runtime, {'--primary': '#336699'}))
  } finally { dom.window.close() }
})

test('普通输入框共享的实际最小高度使用已审查的行高回退', () => {
  const source = ['../apps/web/src/shared/ui/composer.css', '../apps/web/src/app/emboss.css']
    .map(path => readFileSync(new URL(path, import.meta.url), 'utf8')).join('\n')
  const rules = []
  postcss.parse(source).walkRules(rule => {
    if (rule.selector !== '.composer-input' && !rule.selector.includes('.conversation-composer:not([data-canvas-layout]) .composer-input')) return
    if (rule.nodes.some(node => node.type === 'decl' && /\blh\b|\dlh\b/.test(node.value))) rules.push(rule.toString())
  })
  assert.ok(rules.length)
  const result = transformWin7Css(rules.join('\n'))
  assert.match(result.css, /\* 1\.5em/)
  assert.doesNotMatch(result.css, /\dlh\b/)
  assert.throws(() => transformWin7Css(':root[data-theme=new-theme] .conversation-composer:not([data-canvas-layout]) .composer-input{min-height:2lh}'), /reviewed line height/)
})
