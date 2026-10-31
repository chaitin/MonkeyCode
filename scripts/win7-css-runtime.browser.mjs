/**
 * [INPUT]: 转换前 CSS 路径、兼容构建报告、本机 Chrome 与 Electron 22。
 * [OUTPUT]: 对照原生混色与兼容产物，验证默认与强调色、壁纸及其透明度别名、设置弹层局部字色、预设恢复及输入框高度。
 * [POS]: Win7 颜色适配的真实浏览器验收；只使用临时页面和隔离用户目录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, _electron as electron } from 'playwright'
import { customAccentVars } from '../apps/web/src/shared/theme/custom-accent.ts'
import { RUNTIME_COLOR_VARIABLES } from './win7-css-runtime.mjs'
import { win7CssRecipe } from './win7-css-recipe.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
assert.ok(process.argv[2], '传入 Vite 生成、尚未经过 Win7 转换的 CSS 路径')
const original = readFileSync(process.argv[2], 'utf8')
const hash = value => createHash('sha256').update(value).digest('hex')
const report = JSON.parse(readFileSync(join(root, '.cache/win7-css-build.json'), 'utf8'))
assert.equal(report.recipe, win7CssRecipe())
const record = report.files.find(file => file.inputSha256 === hash(original))
assert.ok(record, '输入 CSS 必须与当前兼容构建记录一致')
const converted = readFileSync(record.file, 'utf8')
assert.equal(hash(converted), record.outputSha256)
const runtime = readFileSync(join(root, 'apps/web/dist-win7', report.runtimeColors.file), 'utf8')
assert.equal(hash(runtime), report.runtimeColors.sha256)
assert.ok(readFileSync(join(root, 'apps/web/dist-win7/index.html'), 'utf8').includes(`data-win7-colors src="/${report.runtimeColors.file}"`))

const entries = Object.entries(record.mixes)
const probes = ['--primary', '--primary-text', '--ring'].map(name => {
  const found = entries.find(([, expression]) => expression.includes(`var(${name})`)
    && expression.includes(name === '--primary' ? 'var(--background)' : 'transparent')
    && [...expression.matchAll(/var\((--[\w-]+)/g)].every(match => match[1] === name || name === '--primary' && match[1] === '--background'))
  assert.ok(found, `构建应包含 ${name} 的混色`)
  return found
})
const settingsProbe = entries.find(([, expression]) => expression.replaceAll(/\s/g, '') === 'color-mix(inoklab,var(--foreground)22%,var(--border))')
assert.ok(settingsProbe, '实际设置弹层局部字色混色必须进入验收')
const properties = ['color', 'background-color', 'border-color']
const wallpaperProbes = entries.filter(([, expression]) => expression.includes('var(--theme-'))
assert.ok(wallpaperProbes.length >= 6, '实际壁纸混色必须进入验收')
const probeCss = legacy => `.win7-color-probe{${probes.map(([id, expression], index) => `${properties[index]}:${legacy ? `var(${id})` : expression}`).join(';')}}\n` +
  wallpaperProbes.map(([id, expression], index) => `.win7-wallpaper-probe-${index}{background-color:${legacy ? `var(${id})` : expression}}`).join('\n') +
  `\n.win7-settings-probe{background-color:${legacy ? `var(${settingsProbe[0]})` : settingsProbe[1]}!important}` +
  '\n.win7-sidebar-probe{background-color:var(--sidebar-accent)}\n*{transition:none!important;animation:none!important}html{font-size:16px}'
const body = '<div class="win7-color-probe" id="root-probe"></div><section class="dark"><div class="win7-color-probe" id="dark-probe"></div></section><div class="conversation-composer"><textarea class="composer-input"></textarea></div>' +
  wallpaperProbes.map((_, index) => `<div class="win7-wallpaper-probe-${index}" id="wallpaper-probe-${index}"></div>`).join('') + '<div class="win7-sidebar-probe" id="sidebar-probe"></div><div data-slot="dialog-content" class="win7-settings-probe" id="settings-probe"></div>'
const states = []
for (const [dark, theme] of [[false, ''], [true, ''], [false, 'century-blue'], [true, 'textured-gray']]) {
  for (const color of ['#ee6633', '#4099dd', '#808080', '#ffffff', '#000000']) states.push({ dark, theme, accent: 'custom', variables: customAccentVars(color, dark) })
  for (const accent of ['', 'ink', 'blue']) states.push({ dark, theme, accent, variables: {} })
}
// 同一组根颜色保持不变时，主题底色仍须由已生成的作用域规则正确切换。
for (const [dark, theme] of [[false, ''], [false, 'century-blue'], [true, ''], [true, 'textured-gray']]) {
  states.push({ dark, theme, accent: 'custom', variables: customAccentVars('#4099dd', dark) })
}
for (const [dark, theme] of [[false, ''], [true, ''], [false, 'century-blue'], [true, 'textured-gray']]) {
  for (const accent of ['blue', 'green', 'custom']) {
    for (const opacity of [0, .25, .5, 1]) {
      states.push({ dark, theme, accent, wallpaper: true, variables: { ...(accent === 'custom' ? customAccentVars('#4099dd', dark) : {}), '--theme-background-opacity': String(opacity) } })
    }
    states.push({ dark, theme, accent, variables: accent === 'custom' ? customAccentVars('#4099dd', dark) : {} })
  }
}

const directory = mkdtempSync(join(tmpdir(), 'monkeyai-win7-colors-'))
const main = join(directory, 'main.cjs')
writeFileSync(main, `const { app, BrowserWindow } = require('electron');
app.setPath('userData', ${JSON.stringify(join(directory, 'profile'))});
app.whenReady().then(() => { app.dock?.hide(); const window = new BrowserWindow({show:false, webPreferences:{nodeIntegration:false,contextIsolation:true,sandbox:true,backgroundThrottling:false}}); window.loadURL('about:blank'); });`)
const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
assert.ok(executablePath, '需要本机 Chrome，可用 CHROME_PATH 指定')
const legacyPath = createRequire(new URL('../apps/desktop-win7/package.json', import.meta.url))('electron')
let modern, legacy
try {
  modern = await chromium.launch({ executablePath, headless: true })
  legacy = await electron.launch({ executablePath: legacyPath, args: [main] })
  const referencePage = await modern.newPage()
  const legacyPage = await legacy.firstWindow()
  assert.equal(await legacyPage.evaluate(() => CSS.supports('color', 'color-mix(in srgb,red,blue)')), false)
  const results = []
  for (const [page, css, compatibility] of [[referencePage, original, false], [legacyPage, converted, true]]) {
    await page.setContent('<style>' + css + '\n' + probeCss(compatibility) + '</style>' + body)
    if (compatibility) await page.addScriptTag({ content: runtime })
    results.push(await page.evaluate(async ({states, names, wallpaperCount}) => {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 1
      const context = canvas.getContext('2d', {willReadFrequently: true})
      const samples = []
      for (const state of states) {
        const root = document.documentElement
        root.classList.toggle('dark', state.dark)
        if (state.theme) root.dataset.theme = state.theme
        else delete root.dataset.theme
        if (state.accent) root.dataset.accent = state.accent
        else delete root.dataset.accent
        root.toggleAttribute('data-custom-background', Boolean(state.wallpaper))
        root.toggleAttribute('data-settings-open', state.theme === 'century-blue')
        for (const name of names) root.style.removeProperty(name)
        for (const [name, value] of Object.entries(state.variables)) root.style.setProperty(name, value)
        await Promise.resolve()
        const colors = ['root-probe', 'dark-probe'].flatMap(id => {
          const style = getComputedStyle(document.getElementById(id))
          return ['color', 'backgroundColor', 'borderTopColor'].map(property => {
            context.clearRect(0, 0, 1, 1)
            context.fillStyle = style[property]
            context.fillRect(0, 0, 1, 1)
            return [...context.getImageData(0, 0, 1, 1).data]
          })
        })
        for (const id of [...Array.from({length: wallpaperCount}, (_, index) => `wallpaper-probe-${index}`), 'sidebar-probe', 'settings-probe']) {
          context.clearRect(0, 0, 1, 1)
          context.fillStyle = getComputedStyle(document.getElementById(id)).backgroundColor
          context.fillRect(0, 0, 1, 1)
          colors.push([...context.getImageData(0, 0, 1, 1).data])
        }
        samples.push({ colors, height: document.querySelector('.composer-input').getBoundingClientRect().height,
          runtimeEmpty: !document.querySelector('[data-win7-runtime-colors]')?.textContent })
      }
      return samples
    }, {states, names: RUNTIME_COLOR_VARIABLES, wallpaperCount: wallpaperProbes.length}))
  }
  for (let index = 0; index < states.length; index++) {
    const expected = results[0][index], actual = results[1][index]
    for (let sample = 0; sample < expected.colors.length; sample++) {
      const left = expected.colors[sample], right = actual.colors[sample]
      // getImageData 反预乘会放大低透明度下的一字节量化差异，比较实际参与合成的预乘颜色。
      assert.ok(Math.abs(left[3] - right[3]) <= 1 && right.slice(0, 3).every((channel, i) => Math.abs(channel * right[3] / 255 - left[i] * left[3] / 255) <= 2),
        JSON.stringify({state: states[index], sample, expected: left, actual: right}))
    }
    assert.ok(Math.abs(actual.height - expected.height) < 1, JSON.stringify({state: states[index], expectedHeight: expected.height, actualHeight: actual.height}))
    if (states[index].accent !== 'custom' && !states[index].wallpaper) assert.equal(actual.runtimeEmpty, true)
  }
  const version = await legacy.evaluate(({ app }) => ({ electron: app.getVersion(), chromium: process.versions.chrome }))
  console.log(JSON.stringify({ modern: modern.version(), legacy: version, states: states.length, colorSamples: states.length * (8 + wallpaperProbes.length), inputHeights: states.length, presetReset: 'passed' }))
} finally {
  await legacy?.close()
  await modern?.close()
  rmSync(directory, {recursive: true, force: true})
}
