/**
 * [INPUT]: 依赖 @monkeyai/ui 的 shadcn.css 与 theme.css、emboss.css、真实偏好仓库、外观设置分区与 ThemeProvider。
 * [OUTPUT]: 验证预设色值、文案、对比度和主题隔离，以及自定义取色、色号、草稿、跨主题切换与根变量清理。自定义按钮优先保留所选原色并翻转字色。浅色和深色的自定义用户气泡同样保留原色并翻转字色，不描边、不加阴影，切回预设时清除气泡变量。浮雕主题下设置弹窗内部控件保持平面，磨砂灰外框浮雕不因此取消。冰川蓝设置里未勾选的勾选框和单选框改用实色中性细线并去掉浅阴影，勾选后仍填主题色。冰川蓝正文是不带色相的中性灰，并关闭液晶亚像素，避免重影；深度不压成近黑，设置弹窗打开时正文和说明比外壳更深，仍不带色相，侧栏不跟随；新建会话比任务标题浅一档，任务标题只比正文浅一点；带选择按钮的组合框聚焦时仍保留和普通输入槽同一档凹槽；冰川蓝账户卡片不套紧凑列表的 3px 内边距，查看积分用菜单浅边；冰川蓝和磨砂灰账户卡片按窗口可用高度展开，不套紧凑列表的 320px 高度上限；冰川蓝浮雕变量不再带模糊半径，用户气泡不描边，比阅读面略浅，靠一点向下的阴影分开。创建任务的底角覆盖必须直接挂在根节点上，不能再写一层 html，否则纸色会从左右下角露出来。冰川蓝创建任务卡片复用浅色模式的宽投影与 24px 圆角，并保留 4% 黑色细描边，分类入口改用无描边中性浅灰底，悬停与选中通过底色加深区分，选择器直接挂在根节点上。磨砂灰和深色侧栏打开的工具选中不用主题色，底和字都是不带色相的灰，也不画主题色焦点框；共享悬停浅底排除调宽手柄及共用导航行，选中规则仍写在它后面；按钮自己的样式在主题覆盖之后仍保持这一档，图标和名称不再单独留主题色。
 * [POS]: 主题色与浅色、冰川蓝工具面板无外框描边的回归测试；改色值或增删颜色后都要跑。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createElement, act } from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { openColorField } from './helpers/color-field.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import { customAccentVars, userBubbleVars } from '../src/shared/theme/custom-accent.ts'

const styles = (name: string) => readFileSync(new URL(`../../../packages/ui/src/styles/${name}`, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
test('light and glacier blue tools keep rounded panels without outer borders', () => {
  const css = readFileSync(new URL('../src/features/workspace/workbench.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const boundary = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([, selectors]) =>
    selectors!.trim() === 'html:root:not(.dark) .workbench-pane:not([hidden])')
  assert.ok(boundary)
  const shared = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([, selectors]) => selectors!.trim() === '.workbench-pane')
  assert.ok(shared)
  assert.match(shared[2]!, /border:\s*0;/)
  assert.match(shared[2]!, /border-radius:\s*var\(--workspace-panel-radius\);/)
  assert.match(shared[2]!, /overflow:\s*hidden;/)
  assert.match(boundary[2]!, /background:\s*#fff;/)
})

const ACCENT_VARS = ['--primary', '--primary-foreground', '--primary-hover', '--primary-text', '--ring', '--sidebar-primary', '--sidebar-primary-foreground', '--sidebar-ring']

/** 按选择器原文收集声明块；同一选择器出现多次时后面的覆盖前面的，和浏览器一致 */
function blocks(css: string): Map<string, Record<string, string>> {
  const out = new Map<string, Record<string, string>>()
  for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const key = selector!.trim().replace(/\s+/g, ' ')
    const declarations = out.get(key) ?? {}
    for (const [, name, value] of body!.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) declarations[name!] = value!.trim()
    out.set(key, declarations)
  }
  return out
}

function oklch(value: string): [number, number, number] {
  const match = /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/.exec(value)
  assert.ok(match, `expected an opaque oklch() color, got ${value}`)
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

// OKLCH → 线性 sRGB → WCAG 相对亮度
function luminance([L, C, H]: [number, number, number]): number {
  const a = C * Math.cos(H * Math.PI / 180), b = C * Math.sin(H * Math.PI / 180)
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3
  const [r, g, bl] = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s]
    .map(v => Math.min(1, Math.max(0, v)))
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!
}
const contrast = (x: string, y: string) => {
  const [hi, lo] = [luminance(oklch(x)), luminance(oklch(y))].sort((p, q) => q - p)
  return (hi! + 0.05) / (lo! + 0.05)
}

function loadPrefs() {
  const writes: unknown[] = []
  const host = { getPrefs: async () => ({}), setPrefs: async (patch: unknown) => { writes.push(patch); return patch } }
  return { host, writes }
}

const theme = blocks(styles('theme.css'))
const preset = blocks(styles('shadcn.css'))
const light = (id: string) => theme.get(`[data-accent='${id}']`)
const dark = (id: string) => theme.get(`.dark[data-accent='${id}'], .dark [data-accent='${id}']`)

async function accents(): Promise<readonly string[]> {
  const { host } = loadPrefs()
  const loader = createSourceLoader({ '@/services/host': { host } })
  return loader.load(loader.source('shared/prefs/store.ts')).ACCENTS
}

test('every accent offered in settings has a full light and dark definition, and no stale colors remain', async () => {
  const offered = await accents()
  assert.equal(offered[0], 'ink', 'the default accent comes first')
  const defined = [...theme.keys()].flatMap(selector => [...selector.matchAll(/\[data-accent='([a-z]+)'\]/g)].map(match => match[1]))
  assert.deepEqual([...new Set(defined)].sort(), [...offered].sort(), 'theme.css defines exactly the accents the settings offer')
  for (const id of offered) {
    for (const [mode, values] of [['light', light(id)], ['dark', dark(id)]] as const) {
      assert.ok(values, `${id} has a ${mode} block`)
      assert.deepEqual(Object.keys(values).sort(), [...ACCENT_VARS].sort(), `${id} ${mode} overrides the same variables as every other accent`)
    }
  }
})

test('the accent roles are exposed as Tailwind colors and fall back to the fill on pages without an accent', () => {
  // 删掉映射，text-primary-text、bg-primary-hover 这些工具类就不会生成；删掉兜底，没挂 data-accent 的页面拿不到值
  const mapping = theme.get('@theme inline')!
  assert.equal(mapping['--color-primary-text'], 'var(--primary-text)')
  assert.equal(mapping['--color-primary-hover'], 'var(--primary-hover)')
  const fallback = theme.get(':root')!
  assert.equal(fallback['--primary-text'], 'var(--primary)')
  assert.match(fallback['--primary-hover']!, /var\(--primary\)/)
})

test('every accent has a name in both languages', async () => {
  const loader = createSourceLoader({})
  const zh = loader.load(loader.source('shared/i18n/locales/settings-zh-CN.ts')).settingsZh
  const en = loader.load(loader.source('shared/i18n/locales/settings-en-US.ts')).settingsEn
  const offered = await accents()
  for (const [locale, names] of [['zh-CN', zh.appearance.accents], ['en-US', en.appearance.accents]] as const) {
    assert.deepEqual(Object.keys(names).sort(), [...offered].sort(), `${locale} names exactly the offered accents`)
    for (const id of offered) assert.ok(typeof names[id] === 'string' && names[id].trim(), `${locale} has a name for ${id}`)
  }
})

test('accent fills carry readable labels and the on-page accent stays readable as text in both modes', async () => {
  const page = { light: preset.get(':root')!['--background']!, dark: preset.get('.dark')!['--background']!, card: preset.get('.dark')!['--card']! }
  for (const id of await accents()) {
    const l = light(id)!, d = dark(id)!
    // 填充色：按钮、气泡上的文字要读得清；实心控件在深色卡片上作为非文字元素至少 3:1
    assert.ok(contrast(l['--primary']!, l['--primary-foreground']!) >= 4.5, `${id}: light fill label`)
    assert.ok(contrast(d['--primary']!, d['--primary-foreground']!) >= 4.5, `${id}: dark fill label ${contrast(d['--primary']!, d['--primary-foreground']!).toFixed(2)}`)
    assert.ok(contrast(d['--primary']!, page.card) >= 3, `${id}: dark fill stands out from cards`)
    // 悬停态：按钮文字照样要读得清，而且看得出变化
    for (const [mode, values] of [['light', l], ['dark', d]] as const) {
      assert.ok(contrast(values['--primary-hover']!, values['--primary-foreground']!) >= 4.5, `${id}: ${mode} hover label ${contrast(values['--primary-hover']!, values['--primary-foreground']!).toFixed(2)}`)
      assert.notEqual(values['--primary-hover'], values['--primary'], `${id}: ${mode} hover is visibly different`)
    }
    // 页面上的主色：链接、选中项和状态文字直接写在页面和卡片底色上
    assert.ok(contrast(l['--primary-text']!, page.light) >= 4.5, `${id}: light on-page accent ${contrast(l['--primary-text']!, page.light).toFixed(2)}`)
    assert.ok(contrast(d['--primary-text']!, page.dark) >= 4.5, `${id}: dark on-page accent`)
    assert.ok(contrast(d['--primary-text']!, page.card) >= 4.5, `${id}: dark on-page accent on cards and dialogs ${contrast(d['--primary-text']!, page.card).toFixed(2)}`)
    assert.equal(l['--primary-text'], l['--primary'], `${id}: in light mode the fill already reads as text, so both roles match`)
    assert.equal(l['--sidebar-primary'], l['--primary'], `${id}: sidebar primary follows the accent`)
    assert.equal(d['--sidebar-primary'], d['--primary'], `${id}: dark sidebar primary follows the accent`)
  }
})

test('the default ink accent keeps the neutral colors that shipped before accents existed', () => {
  for (const [values, base] of [[light('ink')!, preset.get(':root')!], [dark('ink')!, preset.get('.dark')!]]) {
    for (const name of ['--primary', '--primary-foreground', '--ring', '--sidebar-ring']) assert.equal(values[name], base[name], name)
    assert.equal(values['--primary-text'], base['--primary'], 'ink uses one color for fills and on-page accents')
  }
})

test('embossed themes use the selected accent for fills, labels, hover and selection without overriding focus colors', () => {
  const css = readFileSync(new URL('../src/app/emboss.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  for (const id of ['century-blue', 'textured-gray']) {
    const root = blocks(css).get(`:root[data-theme='${id}']`)!
    assert.ok(root, `${id}: named theme exists`)
    for (const name of ACCENT_VARS) assert.equal(root[name], undefined, `${id}: ${name} comes from the selected accent`)
    const body = (selector: string) => {
      const rule = rules.find(([, selectors]) => selectors!.split(',').some(value => value.trim() === `:root[data-theme='${id}'] ${selector}`))
      assert.ok(rule, `${id}: missing ${selector}`)
      return rule[2]!
    }
    for (const selector of ["[data-slot='button'].bg-primary", '.composer-send']) {
      assert.match(body(selector), /background:\s*var\(--primary\);/)
      assert.match(body(selector), /color:\s*var\(--primary-foreground\);/)
      assert.match(body(`${selector}:hover:not(:disabled)`), /background:\s*var\(--primary-hover\);/)
      assert.match(body(`${selector}:hover:not(:disabled)`), /color:\s*var\(--primary-foreground\);/)
      assert.match(body(`${selector}:disabled`), /background:\s*var\(--emboss-paper\);/)
    }
    assert.match(body("[data-slot='switch'][data-checked]"), /background:\s*var\(--primary\);/)
    assert.match(body(".app-sidebar .sidebar-session > [data-sidebar='menu-button'][data-selected]"), /inset 3px 0 0 var\(--primary-text\)/)
  }
  assert.doesNotMatch(css, /--emboss-sage/, 'no separate fixed green palette remains')
})

test('glacier blue ink stays dark enough that antialiased strokes do not look blurred', () => {
  const css = readFileSync(new URL('../src/app/emboss.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const blue = blocks(css).get(":root[data-theme='century-blue']")
  assert.ok(blue, 'century-blue theme exists')
  const ink = blue['--emboss-ink']!, quiet = blue['--emboss-ink-quiet']!, nav = blue['--emboss-ink-nav']!, soft = blue['--emboss-ink-soft']!, surface = blue['--emboss-surface']!
  assert.equal(oklch(ink)[1], 0, 'blue-tinted ink fringes into a ghost edge on the cool shell')
  assert.equal(oklch(quiet)[1], 0)
  assert.equal(oklch(nav)[1], 0)
  assert.equal(oklch(soft)[1], 0)
  assert.ok(oklch(ink)[0] >= 0.32 && oklch(ink)[0] <= 0.36, `body ink ${ink} is either too heavy or washed out`)
  assert.ok(oklch(quiet)[0] > oklch(ink)[0] && oklch(quiet)[0] < oklch(nav)[0], 'task titles are darker than device and new-session labels, but lighter than body ink')
  assert.ok(oklch(nav)[0] < oklch(soft)[0], 'device and new-session labels stay darker than section labels')
  assert.match(css, /:root\[data-theme='century-blue'\][^{]*\{[^}]*-webkit-font-smoothing:\s*antialiased;/)
  assert.ok(contrast(soft, surface) >= 5.5, `auxiliary ink contrast ${contrast(soft, surface).toFixed(1)} still washes out small text`)
  const session = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([, selectors, body]) => selectors!.includes("data-theme='century-blue'") && selectors!.includes(".sidebar-session > [data-sidebar='menu-button']") && !selectors!.includes('[data-selected]') && /color\s*:/.test(body!))
  assert.ok(session, 'century-blue session titles need an explicit color')
  assert.match(session[2]!, /color:\s*var\(--emboss-ink-quiet\);/)
  assert.doesNotMatch(session[2]!, /color-mix|sidebar-foreground/, 'session titles must not match body ink or wash into auxiliary gray')
  const navLabel = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([, selectors, body]) => selectors!.includes("data-theme='century-blue'") && selectors!.includes('.sidebar-compose') && /color\s*:/.test(body!))
  assert.ok(navLabel, 'century-blue new-session label needs an explicit color')
  assert.match(navLabel[2]!, /color:\s*var\(--emboss-ink-nav\);/)
  assert.equal(blocks(css).get(":root[data-theme='textured-gray']")?.['--emboss-ink'], 'oklch(0.92 0.006 264)')
})

test('frosted gray sidebar tool selection stays neutral gray instead of the accent', () => {
  const css = readFileSync(new URL('../src/app/emboss.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const rule = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([, selectors, body]) => selectors!.includes("data-theme='textured-gray'") && selectors!.includes("button.workbench-tool-button[aria-pressed='true']") && /background\s*:/.test(body!))
  assert.ok(rule, 'frosted gray needs an explicit selected tool color')
  assert.doesNotMatch(rule[1]!, /century-blue/, 'glacier blue does not share this neutral tool selection')
  assert.match(rule[1]!, /:is\(:hover, :focus-visible, :active\)/, 'hover must not fall back to the accent')
  assert.match(rule[2]!, /background:\s*oklch\(0\.36 0 0\);/)
  assert.match(rule[2]!, /color:\s*oklch\(0\.92 0 0\);/)
  assert.doesNotMatch(rule[2]!, /primary|264/, 'selected tool must not use the accent or the blue-gray hue')
  assert.equal(oklch('oklch(0.36 0 0)')[1], 0)
  assert.equal(oklch('oklch(0.92 0 0)')[1], 0)
  const wash = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([, selectors]) => selectors!.includes(".app-sidebar [data-slot='sidebar-inner'] :is(button, a)") && selectors!.includes(":not([data-slot='sidebar-rail']):not(:disabled):is(:hover, [aria-expanded='true'])"))?.index ?? -1
  const selected = css.indexOf("button.workbench-tool-button[aria-pressed='true']")
  assert.ok(wash >= 0 && selected > wash, 'the neutral selection must come after the shared sidebar wash so equal specificity still wins')
  const buttonCss = readFileSync(new URL('../src/features/workspace/workbench.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const accent = buttonCss.indexOf(".workbench-tool-button[data-active='true'] { color: var(--primary-text)")
  const neutral = buttonCss.indexOf(":root[data-theme='textured-gray'] .workbench-tool-button[data-active='true']")
  assert.ok(accent >= 0 && neutral > accent, 'the button stylesheet loads after the theme file, so the neutral color has to live there and come after the accent color')
  const glyph = [...buttonCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([, selectors, body]) => selectors!.includes("data-theme='textured-gray'") && selectors!.includes(".workbench-tool-button[data-active='true'] svg") && /color\s*:/.test(body!))
  assert.ok(glyph, 'the icon needs its own neutral color, or it keeps the accent')
  assert.match(glyph[2]!, /color:\s*oklch\(0\.92 0 0\);/)
  assert.match(glyph[2]!, /background:\s*transparent;/)
  assert.doesNotMatch(glyph[1]!, /century-blue/)
  const dark = [...buttonCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([, selectors, body]) => selectors!.includes('html.dark:not([data-theme=\'textured-gray\'])') && selectors!.includes(".workbench-tool-button[data-active='true']") && /background\s*:/.test(body!) && !selectors!.includes(".workbench-tool-button[data-active='true'] svg"))
  assert.ok(dark, 'plain dark theme needs its own neutral tool selection')
  assert.match(dark[2]!, /background:\s*oklch\(0\.28 0 0\);/)
  assert.match(dark[2]!, /color:\s*oklch\(0\.92 0 0\);/)
  assert.match(dark[2]!, /outline:\s*none;/)
  assert.doesNotMatch(dark[2]!, /primary|ring/)
  const darkGlyph = [...buttonCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([, selectors, body]) => selectors!.includes('html.dark:not([data-theme=\'textured-gray\'])') && selectors!.includes(".workbench-tool-button[data-active='true'] svg") && /color\s*:/.test(body!))
  assert.ok(darkGlyph, 'the dark theme icon must not keep the accent')
  assert.match(darkGlyph[2]!, /color:\s*oklch\(0\.92 0 0\);/)
})

test('glacier blue settings text is darker neutral gray so the antialiased edge stays a hairline', () => {
  const css = readFileSync(new URL('../src/app/emboss.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const blue = blocks(css).get(":root[data-theme='century-blue']")
  assert.ok(blue, 'century-blue theme exists')
  const paper = blue['--emboss-paper']!, shell = oklch(blue['--emboss-ink']!)
  const rule = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([, selectors, body]) => selectors!.includes("data-theme='century-blue'") && selectors!.includes('[data-settings-open]') && selectors!.includes("[data-slot='dialog-content']") && selectors!.includes("[data-slot='select-content']") && /--foreground\s*:/.test(body!))
  assert.ok(rule, 'settings dialog needs its own ink')
  assert.doesNotMatch(rule[1]!, /textured-gray/, 'frosted gray does not follow the settings ink')
  const declared = blocks(css).get(rule[1]!.trim().replace(/\s+/g, ' '))
  assert.ok(declared, 'settings ink declarations are missing')
  const ink = declared['--foreground']!, soft = declared['--muted-foreground']!
  assert.equal(oklch(ink)[1], 0, 'settings ink must stay neutral or the edge splits into a second color')
  assert.equal(oklch(soft)[1], 0)
  assert.ok(oklch(ink)[0] <= 0.24 && oklch(ink)[0] >= 0.18, `settings body ${ink} is still light enough to halo, or crushed to black`)
  assert.ok(oklch(ink)[0] < shell[0], 'settings body must be darker than the shell ink')
  assert.ok(oklch(soft)[0] > oklch(ink)[0] && oklch(soft)[0] <= shell[0], 'settings descriptions stay lighter than body, but not lighter than shell body')
  assert.equal(declared['--emboss-ink'], ink)
  assert.equal(declared['--popover-foreground'], ink)
  assert.equal(declared['--muted-foreground'], declared['--emboss-ink-soft'])
  assert.ok(contrast(soft, paper) >= 7, `settings description contrast ${contrast(soft, paper).toFixed(1)} still washes out`)
})

test('glacier blue folder field keeps the same well as a plain input, including while focused', () => {
  const css = readFileSync(new URL('../src/app/emboss.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  const well = rules.find(([, selectors, body]) => selectors!.includes("[data-slot='input-group']:not(.composer-surface):not([data-search-field])") && selectors!.includes(':focus-within') && /background:\s*var\(--emboss-well\)/.test(body!) && /box-shadow:\s*var\(--emboss-inset-sm\)/.test(body!))
  assert.ok(well, 'focused folder input group must keep the recessed well')
  const wipe = rules.find(([, selectors, body]) => /\[data-slot='input-group'\]:focus-within/.test(selectors!) && !selectors!.includes('.composer-surface') && !selectors!.includes('[data-search-field]') && /background:\s*transparent/.test(body!))
  assert.equal(wipe, undefined, 'a bare input-group focus rule must not erase the folder field edge')
})

test('glacier blue replaces blurry emboss with an opaque hairline', () => {
  const css = readFileSync(new URL('../src/app/emboss.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const blue = blocks(css).get(":root[data-theme='century-blue']")
  const gray = blocks(css).get(":root[data-theme='textured-gray']")
  assert.ok(blue && gray)
  const blurRadius = (value: string) => value.split(/,(?![^()]*\))/).map(layer => {
    const lengths = [...layer.matchAll(/-?\d+(?:\.\d+)?px/g)].map(match => Number.parseFloat(match[0]))
    return lengths.length >= 3 ? lengths[2] : 0
  })
  for (const name of ['--emboss-raise', '--emboss-raise-sm', '--emboss-inset', '--emboss-inset-sm', '--shadow-floating', '--shadow-dialog']) {
    const value = blue[name]
    assert.ok(value, name)
    assert.ok(blurRadius(value).every(radius => radius === 0), `${name} still blurs: ${value}`)
  }
  assert.equal(blue['--emboss-menu-shadow'], 'none')
  assert.doesNotMatch(blue['--emboss-edge'] ?? '', /\//, 'the hairline must be opaque')
  assert.ok(blurRadius(gray['--emboss-raise']!).some(radius => radius > 0), 'frosted gray keeps its emboss')
  const bubble = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([, selectors]) => selectors!.includes("data-theme='century-blue'") && selectors!.includes(".chat-message[data-role='user']"))
  assert.ok(bubble, 'glacier blue user bubble rule is missing')
  assert.match(bubble[2]!, /border:\s*0;/)
  assert.doesNotMatch(bubble[2]!, /border:\s*1px/)
  assert.match(bubble[2]!, /background:\s*var\(--emboss-bubble\);/)
  assert.match(bubble[2]!, /box-shadow:\s*var\(--emboss-bubble-shadow\);/)
  const bubbleFill = blue['--emboss-bubble']
  assert.ok(bubbleFill, 'glacier blue user bubble needs its own fill')
  const [bubbleL] = oklch(bubbleFill)
  const [paperL] = oklch(blue['--emboss-paper']!)
  assert.ok(bubbleL > paperL, 'bubble must be lighter than the page')
  assert.ok(bubbleL - paperL <= 0.02, 'bubble must only be slightly lighter than the page')
  assert.ok(contrast(blue['--emboss-ink']!, bubbleFill) >= 7, `bubble text contrast ${contrast(blue['--emboss-ink']!, bubbleFill).toFixed(2)} washes out`)
  const bubbleShadow = blue['--emboss-bubble-shadow']
  assert.ok(bubbleShadow, 'glacier blue user bubble needs a little shadow')
  assert.doesNotMatch(bubbleShadow, /0px 0px 0px 1px/, 'bubble shadow must not become a stroke')
  assert.ok(blurRadius(bubbleShadow).some(radius => radius > 0 && radius <= 12), `bubble shadow is not a little drop: ${bubbleShadow}`)
  const home = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([, selectors, body]) => selectors!.includes("data-theme='century-blue'") && selectors!.includes('.new-session-entry .composer-frame') && /border:\s*1px solid rgb\(0 0 0 \/ 4%\);/.test(body!))
  assert.ok(home, '冰川蓝创建任务卡片保留低对比度细描边')
  assert.match(home[2]!, /border-radius:\s*24px;/)
  const shared = readFileSync(new URL('../src/shared/ui/composer-layout.css', import.meta.url), 'utf8')
  const shadow = /box-shadow:\s*([^;]+);/.exec(home[2]!)?.[1]
  assert.ok(shadow)
  assert.ok(shared.includes(`box-shadow: ${shadow};`), 'glacier blue reuses the light card shadow')
  assert.match(home[1]!, /:focus-within/)
  assert.doesNotMatch(css, /\.new-session-entry[^{}]*\.composer-frame:is\(:hover, :focus-within\)[^{]*\{[^}]*border-color:/, 'hovering and typing must not restore the old outline')
  assert.match(home[2]!, /overflow:\s*hidden;/)
  assert.match(home[2]!, /background:\s*oklch\(0\.962 0\.006 250\);/)
  assert.doesNotMatch(css, /\.chat-page\.new-session-page\s*\{[^}]*--emboss-surface/, 'the create page must not be painted with the sidebar gray')
  assert.ok(css.indexOf("box-shadow: var(--emboss-raise);") < css.indexOf(home[0]!), 'the soft card shadow must come after the shared outside ring')
  const foot = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([, selectors, body]) => selectors!.trim().startsWith(":root[data-theme='century-blue']") && selectors!.includes('.new-session-entry .composer-footnote') && /border-radius:\s*0;/.test(body!))
  assert.ok(foot, 'glacier blue project bar must not round its own bottom corners')
  assert.doesNotMatch(home[1]!, /:root\[[^\]]+\] html\b/, 'root is the html element; a descendant html never matches and the paper color shows in the corners')
  assert.doesNotMatch(foot[1]!, /:root\[[^\]]+\] html\b/, 'root is the html element; a descendant html never matches and the paper color shows in the corners')
  const surface = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([, selectors, body]) => selectors!.includes("data-theme='century-blue'") && selectors!.includes('.new-session-entry .composer-surface') && /background:\s*oklch/.test(body!))
  assert.ok(surface, 'glacier blue create-task input stays slightly lighter than the page without using pure white')
  const fill = /background:\s*(oklch\([^;]+\));/.exec(surface[2]!)?.[1]
  assert.ok(fill)
  const [inputL] = oklch(fill)
  assert.ok(inputL > paperL && inputL < 1, 'input fill must sit between the page and pure white')
  assert.match(surface[2]!, /border-radius:\s*0;/)
  assert.doesNotMatch(surface[1]!, /:root\[[^\]]+\] html\b/)
  const category = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([, selectors, body]) => selectors!.includes("data-theme='century-blue'") && selectors!.includes('.design-category-row button') && /background:\s*oklch\(0\.97 0 0\);/.test(body!))
  const selected = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([, selectors, body]) => selectors!.includes("data-theme='century-blue'") && selectors!.includes('.design-category-row button[aria-pressed=\'true\']') && /background:\s*color-mix\(in oklab, var\(--foreground\) 8%, oklch\(0\.97 0 0\)\)/.test(body!))
  assert.ok(category, 'resting category buttons use the light theme neutral fill')
  assert.match(category[2]!, /border:\s*1px solid transparent;/)
  assert.ok(selected, 'selected category buttons deepen their fill instead of adding a border')
  assert.doesNotMatch(selected[2]!, /border-color:/)
  assert.doesNotMatch(category[1]!, /:root\[[^\]]+\] html\b/, 'root is the html element; a descendant html never matches and the input border stays')
  assert.doesNotMatch(selected[1]!, /:root\[[^\]]+\] html\b/)
})

test('embossed themes keep a visible hover fill on dialog close buttons', async (t) => {
  const css = readFileSync(new URL('../src/app/emboss.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const rule = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([, selectors]) => selectors!.includes("[data-slot='dialog-close']") && selectors!.includes(':hover'))
  assert.ok(rule, 'dialog close hover is missing')
  assert.match(rule[1]!, /data-theme='century-blue'/)
  assert.match(rule[1]!, /data-theme='textured-gray'/)
  assert.match(rule[1]!, /:not\(:disabled\)/)
  assert.match(rule[1]!, /\.settings-nav \[data-slot='button'\]:not\(:disabled\):not\(\[aria-current='page'\]\)/)
  assert.match(rule[2]!, /background-color:\s*var\(--emboss-hover\);/)
  assert.match(rule[2]!, /transition-duration:\s*0s;/)
  assert.doesNotMatch(rule[2]!, /color-mix|var\(--muted\)/, 'oklab mixes stay transparent through the Windows background transition')
  const themes = blocks(css)
  assert.equal(themes.get(":root[data-theme='century-blue']")?.['--emboss-hover'], 'oklch(0.92 0.008 250)')
  assert.equal(themes.get(":root[data-theme='textured-gray']")?.['--emboss-hover'], 'oklch(0.44 0.012 264)')

  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const loader = createSourceLoader({
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
  })
  const ui = (name: string) => fileURLToPath(new URL(`../../../packages/ui/src/components/${name}`, import.meta.url))
  const { Dialog, DialogClose, DialogContent, DialogTitle } = loader.load(ui('dialog.tsx'))
  const { Button } = loader.load(ui('button.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await act(async () => root.unmount())
    dom.close()
  })
  await act(async () => {
    root.render(createElement(Dialog, { open: true },
      createElement(DialogContent, { showCloseButton: true, closeLabel: 'Close' },
        createElement(DialogTitle, null, 'Settings'),
        createElement(DialogClose, { render: createElement(Button, { variant: 'ghost', size: 'icon-sm', 'aria-label': 'settings-close' }) }, 'x'),
      ),
    ))
  })
  const custom = document.querySelector('[aria-label="settings-close"]')
  const builtin = [...document.querySelectorAll('button')].find(button => button.getAttribute('aria-label') !== 'settings-close' && button.querySelector('.sr-only'))
  assert.equal(custom?.getAttribute('data-slot'), 'dialog-close', 'settings close button must keep the dialog-close slot so the hover rule applies')
  assert.equal(builtin?.getAttribute('data-slot'), 'dialog-close', 'default dialog close button must keep the dialog-close slot')
})

function splitSelectors(selector: string) {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < selector.length; i++) {
    const char = selector[i]
    if (char === '(') depth++
    else if (char === ')') depth--
    else if (char === ',' && depth === 0) {
      parts.push(selector.slice(start, i).trim())
      start = i + 1
    }
  }
  parts.push(selector.slice(start).trim())
  return parts.filter(Boolean)
}

test('open settings flattens interior controls without removing emboss outside the dialog', async (t) => {
  const css = readFileSync(new URL('../src/app/emboss.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  const flat = rules.find(([, selectors, body]) => selectors!.includes('[data-settings-open]') && selectors!.includes("[data-slot='button'].bg-primary") && /background:\s*var\(--primary\)/.test(body!) && /box-shadow:\s*none/.test(body!))
  assert.ok(flat, 'settings primary buttons keep a solid fill and drop the raised shadow')
  assert.doesNotMatch(flat[2]!, /999px|var\(--emboss-raise/)
  const hover = rules.find(([, selectors, body]) => selectors!.includes('[data-settings-open]') && selectors!.includes(":not([aria-current='page'])") && /background-color:\s*var\(--emboss-hover\)/.test(body!))
  assert.ok(hover, 'settings hover needs a solid fill')
  assert.match(hover[2]!, /transition-duration:\s*0s/)
  assert.doesNotMatch(hover[2]!, /color-mix|var\(--muted\)/)
  const shell = rules.find(([, selectors, body]) => selectors!.includes("[data-slot='dialog-content']") && !selectors!.includes('[data-settings-open]') && /box-shadow:\s*var\(--emboss-raise\)/.test(body!))
  assert.ok(shell, 'the dialog frame keeps its emboss')
  const gray = rules.find(([, selectors, body]) => selectors!.includes("data-theme='textured-gray'") && selectors!.includes('[data-settings-open]') && selectors!.includes('button') && /box-shadow:\s*none/.test(body!) && /transition-duration:\s*0s/.test(body!))
  assert.ok(gray, 'textured-gray settings buttons drop emboss without a shadow transition')
  assert.doesNotMatch(gray![1]!, /\bhtml\b/)
  const mouseFocus = rules.find(([, selectors, body]) => selectors!.includes("data-theme='textured-gray'") && selectors!.includes('[data-settings-open]') && selectors!.includes(':focus') && !selectors!.includes(':focus-visible') && /outline:\s*none/.test(body!))
  assert.ok(mouseFocus, 'a clicked textured-gray settings button does not stack an outline on its border')

  const dom = createMarkdownDom()
  t.after(() => {
    document.documentElement.removeAttribute('data-settings-open')
    dom.close()
  })
  document.documentElement.dataset.theme = 'century-blue'
  document.documentElement.setAttribute('data-settings-open', '')
  const dialog = document.createElement('div')
  dialog.dataset.slot = 'dialog-content'
  const inside = document.createElement('button')
  inside.dataset.slot = 'button'
  inside.className = 'bg-primary border-border'
  const outside = inside.cloneNode() as HTMLButtonElement
  const input = document.createElement('input')
  input.dataset.slot = 'input'
  dialog.append(inside, input)
  document.body.append(dialog, outside)
  const flatSelector = splitSelectors(flat[1]!).find(selector => selector.includes("[data-slot='button'].bg-primary") && !selector.includes(':hover') && !selector.includes(':disabled'))
  assert.ok(flatSelector, 'a resting primary selector exists')
  assert.equal(inside.matches(flatSelector!), true, 'a settings button uses the flat rule')
  assert.equal(outside.matches(flatSelector!), false, 'a button outside settings does not use the flat rule')
  const raised = splitSelectors(rules.find(([, selectors]) => selectors!.includes("[data-slot='button'].border-border:not(.chat-latest-button)") && !selectors!.includes(':active') && !selectors!.includes(':focus'))![1]!).find(selector => selector.includes("data-theme='century-blue'"))
  assert.equal(outside.matches(raised!), true, 'outline buttons outside settings stay raised')

  const flatInput = rules.find(([, selectors, body]) => selectors!.includes('[data-settings-open]') && selectors!.includes("[data-slot='input']") && !selectors!.includes(':focus') && /box-shadow:\s*none/.test(body!) && /border-color:\s*var\(--border\)/.test(body!))
  assert.ok(flatInput, 'settings inputs use a border instead of a recessed well')
  assert.equal(input.matches(splitSelectors(flatInput[1]!).find(selector => selector.includes("[data-slot='input']") && !selector.includes(':focus'))!), true)
  assert.equal(outside.matches(splitSelectors(flatInput[1]!).find(selector => selector.includes("[data-slot='input']")) ?? 'button'), false)

  let open = true
  let closed = 0
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@/services/host': { host: { kind: 'web', applicationSettings: { onOpen: () => () => {}, closed: async () => { closed++ } } }, windowTarget: () => ({ transport: 'local' }) },
    '@/features/sessions/store': { useSessions: (select: (s: object) => unknown) => select({ ready: true }) },
    '@/features/settings/store': { useSettings: (select: (s: object) => unknown) => select({ config: null }) },
    '@/features/sessions/DisconnectedBanner': { DisconnectedBanner: () => null },
    '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ isOpen: open, section: 'account', sections: [], show() {}, close() { open = false } }) },
    '@/features/updates/useUpdateStatus': { useUpdateStatus: () => ({ status: null }) },
    '@/features/updates/UpdateBadge': { UpdateBadge: () => null },
    '@/pages/settings/SettingsSection': { SettingsSection: () => null },
    './SettingsSection': { SettingsSection: () => null },
    '@/features/settings/sections': { SETTINGS_SECTION_GROUPS: [], SETTINGS_SECTIONS: [] },
  })
  const { SettingsDialog } = loader.load(loader.source('pages/settings/SettingsDialog.tsx'))
  const { createRoot } = await import('react-dom/client')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  await act(async () => { root.render(createElement(SettingsDialog)) })
  assert.equal(document.documentElement.hasAttribute('data-settings-open'), true, 'opening settings marks the root so portaled editors flatten too')
  open = false
  await act(async () => { root.render(createElement(SettingsDialog)) })
  assert.equal(document.documentElement.hasAttribute('data-settings-open'), false, 'closing settings restores emboss outside the dialog')
  assert.equal(closed, 1, 'closing the application dialog restores the originating window once')
  await act(async () => root.unmount())
})

test('glacier blue settings checkboxes use a solid neutral edge instead of a blurred input border', (t) => {
  const css = readFileSync(new URL('../src/app/emboss.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  const edge = rules.find(([, selectors, body]) => selectors!.includes("data-theme='century-blue'") && selectors!.includes('[data-settings-open]') && selectors!.includes("[data-slot='popover-content']") && selectors!.includes("[data-slot='checkbox']") && selectors!.includes(':not([data-checked])') && /border-color:\s*oklch\(0\.55 0 0\)/.test(body!) && /background:\s*var\(--emboss-paper\)/.test(body!))
  assert.ok(edge, 'an unchecked settings checkbox needs a solid neutral edge on the paper')
  assert.doesNotMatch(edge![1]!, /\bhtml\b/)
  assert.equal(oklch('oklch(0.55 0 0)')[1], 0, 'a blue-tinted edge ghosts on the cool paper')
  assert.ok(contrast('oklch(0.55 0 0)', 'oklch(0.984 0.002 250)') >= 3, 'the empty checkbox edge must stay readable on glacier-blue paper')
  const shadow = rules.find(([, selectors, body]) => selectors!.includes("data-theme='century-blue'") && selectors!.includes('[data-settings-open]') && selectors!.includes("[data-slot='checkbox']") && !selectors!.includes(':not([data-checked])') && /box-shadow:\s*none/.test(body!))
  assert.ok(shadow, 'the checkbox shadow is the blur; both empty and checked boxes drop it')
  assert.doesNotMatch(shadow![2]!, /border-color/)

  const dom = createMarkdownDom()
  t.after(() => {
    document.documentElement.removeAttribute('data-settings-open')
    dom.close()
  })
  document.documentElement.dataset.theme = 'century-blue'
  document.documentElement.setAttribute('data-settings-open', '')
  const popover = document.createElement('div')
  popover.dataset.slot = 'popover-content'
  const box = document.createElement('button')
  box.dataset.slot = 'checkbox'
  const outside = box.cloneNode() as HTMLButtonElement
  popover.append(box)
  document.body.append(popover, outside)
  const empty = splitSelectors(edge![1]!).find(selector => selector.includes("[data-slot='popover-content']") && selector.includes("[data-slot='checkbox']"))
  assert.ok(empty)
  assert.equal(box.matches(empty!), true, 'the tag-filter checkbox in a settings popover uses the solid edge')
  assert.equal(outside.matches(empty!), false, 'a checkbox outside the settings popover keeps its own edge')
  box.dataset.checked = ''
  assert.equal(box.matches(empty!), false, 'a checked box keeps the theme fill instead of the gray edge')
})

test('picking a swatch in appearance settings saves the accent and the whole page follows it', async (t) => {
  const dom = createMarkdownDom()
  // Base UI 的单选在点击时构造 PointerEvent，jsdom 没有，用 MouseEvent 顶上；测试结束后还原全局
  const window = document.defaultView! as Window & typeof globalThis
  const globals = ['HTMLInputElement', 'HTMLButtonElement', 'Document', 'ShadowRoot', 'SVGElement', 'PointerEvent', 'NodeList', 'Element']
  const previous = globals.map(name => Object.getOwnPropertyDescriptor(globalThis, name))
  window.PointerEvent ??= window.MouseEvent as typeof PointerEvent
  globals.forEach(name => Object.defineProperty(globalThis, name, { configurable: true, value: (window as any)[name] }))
  const { createRoot } = await import('react-dom/client')
  const { host, writes } = loadPrefs()
  const stub = (name: string) => ({ [name]: () => null })
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    'sonner': { toast: { error() {} } },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/lib/utils': { cn: (...parts: unknown[]) => parts.filter(Boolean).join(' ') },
    '@/services/host': { host },
    '@/features/settings/store': { useSettings: (select: (state: unknown) => unknown) => select({ saveDisplay: async () => {} }) },
    '@/shared/i18n': { LOCALES: [{ value: 'zh-CN', label: '简体中文' }], setLocale() {} },
    '@/shared/errors': { errorMessage: String },
    '@/features/browser-control/BrowserControl': stub('BrowserConnectionSettings'),
    './shared': { RefreshResources: () => null, useSettingsData: () => ({ config: null }) },
    './sections/AccountSection': stub('AccountSection'),
    './sections/BillingSection': { BillingSection: () => null, BillingRefresh: () => null },
    './sections/DiagnosticsSection': stub('DiagnosticsSection'),
    './sections/ExpertsSection': stub('ExpertsSection'),
    './sections/LinuxDesktopEntrySection': stub('LinuxDesktopEntrySection'),
    './sections/ModelsSection': stub('ModelsSection'),
    './sections/RulesSection': stub('RulesSection'),
    './sections/ShortcutsSection': stub('ShortcutsSection'),
    './sections/SkillsSection': stub('SkillsSection'),
    './sections/ToolsSection': stub('ToolsSection'),
    './sections/UpdatesSection': stub('UpdatesSection'),
  })
  const { usePrefs } = loader.load(loader.source('shared/prefs/store.ts'))
  const { ThemeProvider } = loader.load(loader.source('shared/theme/ThemeProvider.tsx'))
  const { SettingsSection } = loader.load(loader.source('pages/settings/SettingsSection.tsx'))
  await usePrefs.getState().hydrate()

  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await act(async () => root.unmount())
    dom.close()
    globals.forEach((name, index) => previous[index] ? Object.defineProperty(globalThis, name, previous[index]!) : delete (globalThis as any)[name])
  })
  await act(async () => root.render(createElement(ThemeProvider, null, createElement(SettingsSection, { section: 'appearance' }))))

  const swatches = [...container.querySelectorAll<HTMLInputElement>('input[type="radio"][data-accent]')]
  assert.deepEqual(swatches.map(swatch => swatch.dataset.accent), [...await accents()], 'one swatch per accent, in order')
  // 每个色块用自己的 data-accent 在子树里取色，能读出颜色名
  assert.equal(swatches[0]!.getAttribute('aria-label'), 'settings.appearance.accents.ink')
  assert.equal(container.querySelector('fieldset legend')?.textContent, 'settings.appearance.accent')
  assert.match(readFileSync(new URL('../../../packages/ui/src/components/color-selector.tsx', import.meta.url), 'utf8'), /arc\(\{ strength: -0\.2 \}\)/)
  assert.equal(document.documentElement.dataset.accent, 'ink', 'the default accent is applied before anything is picked')
  assert.equal(swatches[0]!.checked, true)
  // 颜色名不常驻在色块后面，只在悬停或聚焦时由提示浮出
  const shownNames = [...container.querySelectorAll('*')].filter(el => el.children.length === 0 && el.textContent?.startsWith('settings.appearance.accents.'))
  assert.deepEqual(shownNames, [], 'no color name is printed next to the swatches')

  const blue = swatches.find(swatch => swatch.dataset.accent === 'blue')!
  await act(async () => blue.click())
  assert.equal(usePrefs.getState().accent, 'blue')
  assert.deepEqual(writes.at(-1), { accent: 'blue' }, 'only the accent is written to the host')
  assert.equal(document.documentElement.dataset.accent, 'blue', 'the root element switches to the picked accent')
  assert.equal(blue.checked, true)
  assert.equal(swatches[0]!.checked, false)

  for (const theme of ['century-blue', 'textured-gray', 'light', 'dark']) {
    await act(async () => usePrefs.getState().update({ theme }))
    assert.equal(document.documentElement.dataset.theme, theme === 'light' || theme === 'dark' ? undefined : theme)
    assert.equal(document.documentElement.classList.contains('dark'), theme === 'dark' || theme === 'textured-gray')
    for (const swatch of swatches) {
      await act(async () => swatch.click())
      assert.equal(document.documentElement.dataset.accent, swatch.dataset.accent, `${theme}: accent follows the picked swatch`)
      assert.equal(swatch.checked, true)
    }
  }

  assert.ok(container.querySelector('[class*="-inset-1"]'), 'the selection ring is present')
  const custom = container.querySelector<HTMLInputElement>('input[type="radio"][aria-label="settings.appearance.customAccent"]')!
  await act(async () => custom.click())
  assert.equal(usePrefs.getState().accent, 'custom')
  assert.equal(custom.checked, true)
  const input = await openColorField(container, 'settings.appearance.pickAccent')
  const picker = container.querySelector<HTMLButtonElement>('[data-color-picker-trigger]')!
  assert.equal(input.value, '7C3AED')
  const type = async (element: HTMLInputElement, value: string, event = 'input') => act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(element, value)
    element.dispatchEvent(new window.Event(event, { bubbles: true }))
  })
  await type(input, '12abef')
  assert.equal(usePrefs.getState().customAccent, '#12ABEF')
  assert.deepEqual(writes.at(-1), { accent: 'custom', customAccent: '#12ABEF' })
  assert.match(picker.textContent!, /#12abef/i)

  await act(async () => input.focus())
  await type(input, '#abc')
  assert.equal(usePrefs.getState().customAccent, '#12ABEF', 'short drafts do not apply before blur')
  await act(async () => input.blur())
  assert.equal(input.value, 'AABBCC', 'three-digit hex expands on commit')
  assert.equal(usePrefs.getState().customAccent, '#AABBCC')

  await act(async () => input.focus())
  await type(input, '#zzzzzz')
  const count = writes.length
  await act(async () => input.blur())
  assert.equal(input.value, 'AABBCC', 'invalid input restores the saved color')
  assert.equal(writes.length, count, 'invalid drafts never reach the host')
  await act(async () => input.focus())
  await type(input, '#123')
  await act(async () => input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  await act(async () => input.blur())
  assert.equal(usePrefs.getState().customAccent, '#AABBCC', 'Escape cancels a short draft')

  await act(async () => document.querySelector<HTMLButtonElement>('[data-color-picker-preset][aria-label="#3478f6"]')!.click())
  assert.equal(input.value, '3478F6', '调色盘预设与 HEX 同步')
  await act(async () => input.focus())
  await type(input, '#de2456')
  await act(async () => input.blur())
  assert.equal(usePrefs.getState().customAccent, '#DE2456')
  assert.equal(input.value, 'DE2456', '共享调色盘与主题色保持同步')
  for (const theme of ['light', 'century-blue', 'light', 'dark', 'textured-gray', 'dark', 'system']) {
    await act(async () => usePrefs.getState().update({ theme }))
    const dark = theme === 'dark' || theme === 'textured-gray'
    const named = theme === 'century-blue' || theme === 'textured-gray'
    const expected = { ...customAccentVars('#DE2456', dark), ...(named ? {} : userBubbleVars('#DE2456', dark)) }
    for (const [key, value] of Object.entries(expected)) assert.equal(document.documentElement.style.getPropertyValue(key), value, `${theme}: ${key}`)
    for (const key of ['--user-bubble', '--user-bubble-foreground']) {
      assert.equal(document.documentElement.style.getPropertyValue(key), named ? '' : expected[key], `${theme}: bubble color does not leak across themes`)
    }
  }
  await act(async () => blue.click())
  assert.equal(container.querySelector('[data-color-picker-trigger]'), null, 'preset selection collapses the editor')
  for (const key of [...ACCENT_VARS, '--user-bubble', '--user-bubble-foreground', '--user-bubble-edge']) assert.equal(document.documentElement.style.getPropertyValue(key), '', 'no inline custom variables leak into presets')
  assert.equal(usePrefs.getState().customAccent, '#DE2456', 'switching to a preset remembers the custom color')
  await act(async () => custom.click())
  assert.equal((await openColorField(container, 'settings.appearance.pickAccent')).value, 'DE2456')
})

test('custom colors remain readable for pale, saturated and neutral input colors', () => {
  const luma = (hex: string) => {
    const linear = [1, 3, 5].map(start => {
      const value = parseInt(hex.slice(start, start + 2), 16) / 255
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
    })
    return linear[0]! * 0.2126 + linear[1]! * 0.7152 + linear[2]! * 0.0722
  }
  const ratio = (a: string, b: string) => (Math.max(luma(a), luma(b)) + 0.05) / (Math.min(luma(a), luma(b)) + 0.05)
  for (const color of ['#FFFFFF', '#000000', '#FFFF00', '#00FF00', '#0000FF', '#FF0000', '#00FFFF', '#FF00FF', '#FBE8FA', '#EFEFD1', '#C6DBFE', '#18181B', '#888888', '#3B82F6']) {
    for (const dark of [false, true]) {
      const vars = customAccentVars(color, dark)
      assert.deepEqual(Object.keys(vars).sort(), [...ACCENT_VARS].sort())
      assert.ok(ratio(vars['--primary']!, vars['--primary-foreground']!) >= 5, `${color}: fill is readable`)
      assert.ok(ratio(vars['--primary-hover']!, vars['--primary-foreground']!) >= 5, `${color}: hover is readable`)
      assert.notEqual(vars['--primary-hover'], vars['--primary'], `${color}: hover differs from the resting fill`)
      for (const bg of dark ? ['#171717', '#262626', '#404044'] : ['#FFFFFF', '#E8EAEE']) {
        assert.ok(ratio(vars['--primary-text']!, bg) >= 4.5, `${color}: text is readable on ${bg}`)
      }
    }
  }
})

test('custom buttons preserve pale colors and share readable labels with the sidebar', () => {
  for (const color of ['#EFEFD1', '#C6DBFE', '#FBE8FA', '#FFFFFF', '#FFFF00', '#00FF00', '#00FFFF', '#18181B', '#000000']) {
    for (const dark of [false, true]) {
      const vars = customAccentVars(color, dark)
      assert.equal(vars['--primary'], color.toLowerCase(), `${color}: the chosen fill is not mixed with gray or black`)
      assert.equal(vars['--primary-foreground'], ['#18181B', '#000000'].includes(color) ? '#ffffff' : '#1a1a1a')
      assert.equal(vars['--sidebar-primary'], vars['--primary'])
      assert.equal(vars['--sidebar-primary-foreground'], vars['--primary-foreground'])
    }
  }
})

test('custom user bubbles keep the picked color and flip the text instead of crushing pale fills', () => {
  const luma = (hex: string) => {
    const linear = [1, 3, 5].map(start => {
      const value = parseInt(hex.slice(start, start + 2), 16) / 255
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
    })
    return linear[0]! * 0.2126 + linear[1]! * 0.7152 + linear[2]! * 0.0722
  }
  const ratio = (a: string, b: string) => (Math.max(luma(a), luma(b)) + 0.05) / (Math.min(luma(a), luma(b)) + 0.05)
  const css = readFileSync(new URL('../src/app/styles.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const marker = "html:root:not([data-theme='century-blue']):not([data-theme='textured-gray']) .chat-message[data-role='user'] > .bg-primary"
  const start = css.indexOf(marker)
  assert.ok(start >= 0, 'light and dark user bubbles must be able to use the picked color')
  const body = css.slice(start, css.indexOf('}', start))
  assert.match(body, /border:\s*0;/)
  assert.match(body, /background:\s*var\(--user-bubble/)
  assert.match(body, /color:\s*var\(--user-bubble-foreground/)
  assert.match(body, /box-shadow:\s*none;/)
  assert.doesNotMatch(body, /user-bubble-edge/)

  const pale = userBubbleVars('#C6DBFE', false)
  assert.equal(pale['--user-bubble'], '#c6dbfe', 'a pale custom color stays on the bubble')
  assert.equal(pale['--user-bubble-foreground'], '#1a1a1a')
  assert.equal(pale['--user-bubble-edge'], undefined)
  assert.equal(pale['--user-bubble'], customAccentVars('#C6DBFE', false)['--primary'], 'pale buttons and bubbles both keep the picked color')

  assert.equal(userBubbleVars('#FFFFFF', false)['--user-bubble'], '#ffffff')
  assert.equal(userBubbleVars('#000000', true)['--user-bubble'], '#000000')

  for (const color of ['#FFFFFF', '#000000', '#FFFF00', '#C6DBFE', '#2563EB', '#3B82F6', '#888888', '#FBE8FA']) {
    for (const dark of [false, true]) {
      const vars = userBubbleVars(color, dark)
      assert.deepEqual(Object.keys(vars).sort(), ['--user-bubble', '--user-bubble-foreground'])
      assert.ok(ratio(vars['--user-bubble']!, vars['--user-bubble-foreground']!) >= 4.5, `${color} ${dark}: bubble text`)
    }
  }
})

test('embossed account cards use the available height without disabling overflow', () => {
  const css = readFileSync(new URL('../src/app/emboss.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  const card = rules.find(([, selector, body]) =>
    selector!.includes(".sidebar-account-card[data-slot='dropdown-menu-content']") &&
    /max-height:\s*var\(--available-height\);/.test(body!))
  assert.ok(card, 'account cards are capped by the viewport, not the compact list height')
  for (const theme of ['century-blue', 'textured-gray']) {
    assert.ok(card[1]!.includes(`[data-theme='${theme}']`), `${theme} uses the same account card height`)
  }
  const compact = rules.find(([, selector, body]) =>
    selector!.includes("[data-slot='dropdown-menu-sub-content']") &&
    /max-height:\s*min\(320px, var\(--available-height, 320px\)\);/.test(body!))
  assert.ok(compact, 'compact menus retain their existing height limit')
  assert.ok(compact.index! < card.index!, 'account card height overrides the compact menu limit')
  assert.doesNotMatch(card[2]!, /overflow(?:-y)?:\s*(?:hidden|clip);/, 'small windows must still be able to scroll')
  const dropdown = readFileSync(new URL('../../../packages/ui/src/components/dropdown-menu.tsx', import.meta.url), 'utf8')
  assert.match(dropdown, /overflow-y-auto/, 'the shared menu keeps scrolling when the viewport is too short')
})

test('sidebar menus keep shared geometry and only inherit the theme colors', () => {
  const css = readFileSync(new URL('../src/app/emboss.css', import.meta.url), 'utf8')
  const popup = ":root:is([data-theme='century-blue'], [data-theme='textured-gray']) .sidebar-popup {"
  const popupBody = css.slice(css.indexOf(popup), css.indexOf('}', css.indexOf(popup)))
  assert.ok(css.includes(popup), 'both named themes share the sidebar menu skin')
  assert.ok(popupBody.includes('outline: 1px solid var(--emboss-menu-border);'), 'the menu edge must not consume layout space')
  assert.doesNotMatch(popupBody, /(?:padding|border-radius|min-height):/, 'theme colors must not override shared geometry')
  const action = ":root[data-theme='century-blue'] .sidebar-account-card [data-slot='dropdown-menu-item'].sidebar-account-action:not(.is-solid){"
  const actionBody = css.slice(css.indexOf(action), css.indexOf('}', css.indexOf(action)))
  assert.ok(actionBody.includes('border-color: var(--emboss-menu-border);'))
  assert.equal(actionBody.includes('var(--border)'), false)
})
