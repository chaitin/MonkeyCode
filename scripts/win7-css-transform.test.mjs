/**
 * [INPUT]: 依赖纯颜色求值、主题转换、P1 扫描器与应用中的默认侧栏和用户 Markdown 样式。
 * [OUTPUT]: 验证百分比运算、alpha、主题级联、默认浅色根规则、局部覆盖与继承，以及构建生成的混色能力探测和未知条件的拒绝；滚动条 auto 颜色重置不保留祖先的兼容颜色。用户气泡代码和文件引用（含关闭排版后的引用与悬停）按前景色保留透明度。
 * [POS]: Win7 CSS 转换回归；比较颜色数值与作用域，不只匹配源码字符串。
 * 固定尺寸文本框回归覆盖显式高度、原生高度和未知取值。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import postcss from 'postcss'
import { converter } from 'culori'
import { evaluateColor, expandVariables } from './win7-css-colors.mjs'
import { transformWin7Css } from './win7-css-transform.mjs'
import { analyzeStylesheets } from './win7-css.mjs'

const rgb = converter('rgb')
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 0.00001, `${actual} != ${expected}`)
const valuesAt = (css, selector) => {
  const result = {}
  postcss.parse(css).walkRules(rule => { if (rule.selector === selector) rule.walkDecls(decl => { result[decl.prop] = decl.value }) })
  return result
}

test('透明混色预乘 alpha，百分比不足 100 时保留透明度乘数', () => {
  for (const mode of ['srgb', 'srgb-linear', 'oklab', 'oklch', 'lab']) {
    const color = rgb(evaluateColor(`color-mix(in ${mode},rgba(255,0,0,.4) 25%,transparent)`))
    close(color.r, 1); close(color.g, 0); close(color.b, 0); close(color.alpha, .1)
  }
  const normalized = rgb(evaluateColor('color-mix(in srgb,red 20%,blue 20%)'))
  close(normalized.r, .5); close(normalized.b, .5); close(normalized.alpha, .4)
  const leading = rgb(evaluateColor('color-mix(in srgb, 25% red, blue)'))
  close(leading.r, .25); close(leading.b, .75)
})

test('半透明颜色的混色端点不重复反预乘，嵌套混色保留色值和 alpha', () => {
  const base = 'rgba(64,128,192,.4)'
  for (const mode of ['srgb', 'srgb-linear', 'oklab', 'oklch', 'lab']) {
    for (const [stops, alpha] of [
      [base + ' 100%,transparent', .4],
      [base + ' 40%,transparent 0%', .16],
      ['transparent 0%,' + base + ' 100%', .4],
      ['transparent 0%,' + base + ' 40%', .16],
      [`color-mix(in ${mode},${base} 50%,transparent) 100%,transparent`, .2],
    ]) {
      const color = rgb(evaluateColor(`color-mix(in ${mode},${stops})`))
      close(color.r, 64 / 255); close(color.g, 128 / 255); close(color.b, 192 / 255)
      close(color.alpha, alpha)
    }
  }
})

test('嵌套变量与混色可求值，未知值和循环必须失败', () => {
  const variables = new Map([['--base','red'],['--alias','var(--base)'],['--mixed','color-mix(in srgb,var(--alias),blue)']])
  const color = rgb(evaluateColor('color-mix(in srgb,var(--mixed),white)', name => variables.get(name)))
  close(color.r, .75); close(color.g, .5); close(color.b, .75)
  assert.throws(() => evaluateColor('color-mix(in srgb,var(--missing,red),white)'), /UNKNOWN_VARIABLE/)
  assert.throws(() => expandVariables('var(--a)', name => name === '--a' ? 'var(--b)' : 'var(--a)'), /CYCLIC_VARIABLE/)
  assert.throws(() => evaluateColor('color-mix(in srgb,currentColor,white)'), /CURRENT_COLOR/)
  assert.throws(() => evaluateColor('color-mix(in srgb,red 0%,blue 0%)'), /INVALID_PERCENTAGE/)
})

test('壁纸混色的百分比 calc 保留运算优先级、单位和预乘透明度', () => {
  for (const opacity of [0, .25, 1]) {
    const color = rgb(evaluateColor('color-mix(in oklab,rgba(255,0,0,.4) calc((1 - var(--opacity) * .5) * 100%),transparent)', () => String(opacity)))
    close(color.r, 1)
    close(color.alpha, .4 * (1 - opacity * .5))
  }
  close(rgb(evaluateColor('color-mix(in srgb,calc((25% + calc(50% / 2)) * 1) red,transparent)')).alpha, .5)
  for (const invalid of ['calc(50% + 1)', 'calc(10% * 10%)', 'calc(20% / 0)', 'calc(20% / 10%)', 'calc(101%)', 'calc(-1%)', 'calc(0.5)', 'calc(50px)', 'calc(abs(10%))']) {
    assert.throws(() => evaluateColor(`color-mix(in srgb,red ${invalid},transparent)`), /INVALID_PERCENTAGE/, invalid)
  }
  const result = transformWin7Css(':root{--background:white}.markdown{--background:0 0% 100%}.sample{background:color-mix(in srgb,var(--background) calc(50% / 2),transparent)}')
  const id = Object.keys(result.report.mixes)[0]
  assert.equal(valuesAt(result.css, '.markdown')[id], 'initial', 'HSL 三元组在裸颜色位置仍须无效')
})

test('百分比 min/max/clamp 支持嵌套与边界，但不接受混合单位、错误参数和未知函数', () => {
  for (const [expression, alpha] of [
    ['clamp(10%,50%,90%)', .5],
    ['clamp(60%,10%,30%)', .6],
    ['min(20%,40%,80%)', .2],
    ['max(20%,40%,80%)', .8],
    ['calc(min(.6,.8) * max(10%,30%))', .18],
    ['CALC(CLAMP(10%,20%,30%) * 2)', .4],
    ['calc(max(10%,clamp(20%,30%,40%)) + min(5%,2%))', .32],
    ['calc(clamp(.72, 1 - 2 * .28, 1) * 100%)', .72],
    ['calc(clamp(.72, 1 + .5 * .28, 1) * 100%)', 1],
  ]) close(rgb(evaluateColor(`color-mix(in srgb,red ${expression},transparent)`)).alpha, alpha)
  for (const invalid of [
    'min()', 'max(10%,)', 'clamp(10%,20%)', 'clamp(10%,20%,30%,40%)',
    'min(10%,1)', 'clamp(.1,20%,.9)', 'max(10px,20%)', 'max(10%,101%)',
    'calc(min(.2,.5))', 'calc(min(20%,1e309%))', 'calc(min(20%,30%) / 0)',
    'calc(min(20%,30%) * 10%)', 'calc(sqrt(4) * 10%)',
  ]) assert.throws(() => evaluateColor(`color-mix(in srgb,red ${invalid},transparent)`), /INVALID_PERCENTAGE/, invalid)
})

test('同一表达式用同一变量，在根、明暗强调色和子树选择器镜像', () => {
  const result = transformWin7Css(':root{--color:red;--alias:var(--color)}.dark{--color:blue}[data-accent=green]{--color:green}.dark[data-accent=green],.dark [data-accent=green]{--color:lime}.a{background:color-mix(in srgb,var(--color) 25%,transparent)}.b{color:color-mix(in srgb,var(--color) 25%,transparent)}')
  assert.equal(Object.keys(result.report.mixes).length, 1)
  const id = Object.keys(result.report.mixes)[0]
  close(rgb(valuesAt(result.css, ':root')[id]).r, 1)
  close(rgb(valuesAt(result.css, '.dark')[id]).b, 1)
  close(rgb(valuesAt(result.css, '[data-accent=green]')[id]).g, 128 / 255)
  close(rgb(valuesAt(result.css, '.dark[data-accent=green],.dark [data-accent=green]')[id]).g, 1)
  assert.equal(valuesAt(result.css, '.a').background, `var(${id})`)
  assert.equal(analyzeStylesheets([{file:'fixture.css',css:result.css}]).summary.total, 0)
})

test('用户 Markdown 实际样式可转换，代码与文件引用按气泡前景色保留透明度', () => {
  const source = readFileSync(new URL('../apps/web/src/app/styles.css', import.meta.url), 'utf8')
  const rules = []
  postcss.parse(source).walkRules(rule => {
    if (rule.selector.includes('[data-user-markdown]') || rule.selector.includes('[data-mention]')) rules.push(rule.toString())
  })
  const themes = new Map([
    [':root', 'white'], ['.dark', 'black'],
    ['[data-accent=blue]', '#f8fafc'],
    ['.dark[data-accent=blue],.dark [data-accent=blue]', '#172554'],
  ])
  const named = new Map([['century-blue', '#112233'], ['textured-gray', '#eeeeee']])
  const palette = [...themes].map(([selector, color]) => `${selector}{--primary-foreground:${color}}`).join('')
    + [...named].map(([theme, color]) => `:root[data-theme=${theme}]{--emboss-ink:${color}}`).join('')
  const result = transformWin7Css(palette + rules.join('\n'))
  const output = postcss.parse(result.css)
  const contexts = [...themes].map(([selector, foreground]) => ({ selector, foreground, theme: undefined }))
  for (const [theme, foreground] of named) {
    for (const scope of [':root', ':root.dark', ':root[data-accent=blue]', ':root.dark[data-accent=blue]']) {
      contexts.push({ selector: `${scope}[data-theme=${theme}]`, foreground, theme })
    }
  }
  for (const [target, property, alpha] of [
    [".chat-message[data-role='user'] [data-user-markdown] .user-markdown-inline-code", 'background', .14],
    [".chat-message[data-role='user'] [data-user-markdown] .user-markdown-code", 'background', .14],
    [".chat-message[data-role='user'] [data-mention]", 'border-color', .28],
    [".chat-message[data-role='user'] [data-mention]", 'background', .1],
    [".chat-message[data-role='user'] button[data-mention]:hover", 'background', .18],
  ]) {
    for (const { selector, foreground, theme } of contexts) {
      let value
      output.walkRules(rule => {
        const matches = rule.selectors.some(part => theme ? part.includes(`[data-theme=${theme}]`) && part.endsWith(` ${target}`) : part === target)
        if (matches) rule.walkDecls(property, decl => { value = decl.value })
      })
      assert.ok(value, `${target} must define ${property}`)
      const variables = valuesAt(result.css, selector)
      const actual = rgb(evaluateColor(value, name => variables[name])), expected = rgb(foreground)
      for (const channel of ['r', 'g', 'b']) close(actual[channel], expected[channel])
      close(actual.alpha, alpha)
    }
  }
  assert.equal(analyzeStylesheets([{ file: 'user-markdown.css', css: result.css }]).summary.total, 0)
  assert.throws(() => transformWin7Css(palette + '.chat-message[data-role=user] [data-user-markdown] .new-component{background:color-mix(in srgb,currentColor,transparent)}'), /explicit fallback/)
})

test('用户 Markdown 主题回退保留媒体查询、supports 和样式层的作用域', () => {
  const selector = '.chat-message[data-role=user] [data-user-markdown] .user-markdown-inline-code'
  const palette = ':root{--primary-foreground:white;--emboss-ink:black}'
  for (const [condition, name] of [['@media(min-width:2000px)', 'media'], ['@supports(display:grid)', 'supports'], ['@layer bubbles', 'layer']]) {
    const result = transformWin7Css(`${palette}${condition}{${selector}{background:color-mix(in srgb,currentColor 14%,transparent)}}`)
    const rules = []
    postcss.parse(result.css).walkRules(rule => { if (rule.selector.includes('[data-user-markdown]')) rules.push(rule) })
    assert.equal(rules.length, 2)
    assert.equal(rules[0].parent.type, 'atrule')
    assert.equal(rules[0].parent.name, name)
    assert.equal(rules[1].parent, rules[0].parent, '主题回退不能逃逸到原条件或样式层之外')
  }
})

test('用户 Markdown 主题回退保留块内声明顺序、important 与后续覆盖优先级', () => {
  const selector = '.chat-message[data-role=user] [data-user-markdown] .user-markdown-inline-code'
  const result = transformWin7Css(`:root{--primary-foreground:white;--emboss-ink:black}
    ${selector}{background:color-mix(in srgb,currentColor 14%,transparent)!important;background-color:red!important;color:inherit}
    ${selector}{background:green!important}`)
  const rules = []
  postcss.parse(result.css).walkRules(rule => { if (rule.selector.includes('[data-user-markdown]')) rules.push(rule) })
  assert.equal(rules.length, 3)
  assert.equal(rules[0].selector, selector)
  assert.equal(rules[2].selector, selector, '后续规则仍在回退规则之后')
  // :where 限定主题但不增加优先级，否则后写的同级规则会失效。
  assert.equal(rules[1].selector.replace(/^:where\([^)]*\)\s+/, ''), selector)
  for (const rule of rules.slice(0, 2)) {
    assert.deepEqual(rule.nodes.map(node => node.prop), ['background', 'background-color', 'color'])
    assert.deepEqual(rule.nodes.map(node => Boolean(node.important)), [true, true, false])
    assert.equal(rule.nodes[1].value, 'red', '后写的 background-color 仍覆盖混色背景')
    assert.equal(rule.nodes[2].value, 'inherit')
  }
  assert.equal(rules[2].nodes[0].value, 'green')
})

test('HSL 三元组覆盖使原混色无效时，保留该局部无效语义而非套用全局颜色', () => {
  const result = transformWin7Css(':root{--color:red}.dark{--color:blue}.markdown{--color:210 40% 98%}.a{background:color-mix(in srgb,var(--color),white)}')
  const id = Object.keys(result.report.mixes)[0]
  assert.equal(valuesAt(result.css, '.markdown')[id], 'initial')
  assert.equal(result.report.invalidContexts.length, 1)
})

test('局部覆盖不重新求值从父级继承的别名', () => {
  const result = transformWin7Css(':root{--color:red;--alias:var(--color)}.dark{--color:blue}.nested{--color:green}.a{background:color-mix(in srgb,var(--alias),transparent)}')
  const id = Object.keys(result.report.mixes)[0]
  assert.equal(valuesAt(result.css, '.nested')[id], undefined)
  assert.equal(valuesAt(result.css, '.dark')[id], undefined)
  close(rgb(valuesAt(result.css, ':root')[id]).r, 1)
  close(rgb(valuesAt(result.css, ':root.dark')[id]).b, 1)
})

test('根级深色声明按双重优先级覆盖，不能混入普通深色子树', () => {
  const result = transformWin7Css(':root{--color:red;--alias:var(--color)}:root.dark{--alias:color-mix(in srgb,var(--color) 40%,transparent)}.dark{--color:blue;--alias:var(--color)}.sample{background:color-mix(in srgb,var(--alias) 50%,transparent)}')
  const id = Object.entries(result.report.mixes).find(([, expression]) => expression.includes('var(--alias)'))[0]
  const light = rgb(valuesAt(result.css, ':root')[id])
  close(light.r, 1); close(light.alpha, .5)
  const subtree = rgb(valuesAt(result.css, '.dark')[id])
  close(subtree.b, 1); close(subtree.alpha, .5)
  const dark = rgb(valuesAt(result.css, ':root.dark')[id])
  close(dark.b, 1); close(dark.alpha, .2)
})

test('默认浅色侧栏按根条件与优先级求值，深色、命名主题和动态强调色不串色', () => {
  const theme = readFileSync(new URL('../packages/ui/src/styles/theme.css', import.meta.url), 'utf8')
  const sidebarRule = postcss.parse(theme).nodes.find(node => node.type === 'rule' && node.selector === ':root:not(.dark):not([data-theme])')
  assert.ok(sidebarRule)
  const result = transformWin7Css(`
    :root{--sidebar:#eee;--muted:#ddd;--primary:red}
    ${sidebarRule.toString()}
    :root{--sidebar:#eee}
    .dark{--sidebar:#222;--muted:#333;--primary:blue}
    [data-accent=green]{--primary:green}
    .dark[data-accent=green],.dark [data-accent=green]{--primary:lime}
    :root[data-theme=paper]{--muted:#ccc}
    html:root[data-custom-background]{--sidebar:#bbb;--muted:#ccc}
    .sample{background:color-mix(in oklab,var(--sidebar) 94%,var(--muted));color:color-mix(in srgb,var(--primary),var(--sidebar))}
  `, { runtimeVariables: ['--primary'] })
  const mixes = Object.entries(result.report.mixes)
  const sidebarId = mixes.find(([, expression]) => expression.includes('94%'))[0]
  const accentId = mixes.find(([, expression]) => expression.includes('var(--primary)'))[0]
  for (const accent of ['', '[data-accent=green]']) {
    for (const [scope, sidebar, muted] of [
      [':root', '#f8f8f8', '#ddd'],
      [':root.dark', '#222', '#333'],
      [':root[data-theme=paper]', '#eee', '#ccc'],
      [':root.dark[data-theme=paper]', '#222', '#ccc'],
      [':root[data-custom-background]', '#f8f8f8', '#ccc'],
      [':root.dark[data-custom-background]', '#bbb', '#ccc'],
      [':root[data-theme=paper][data-custom-background]', '#bbb', '#ccc'],
    ]) {
      const selector = scope.replace(/^:root(\.dark)?/, '$&' + accent)
      assert.equal(valuesAt(result.css, selector)[sidebarId], evaluateColor(`color-mix(in oklab,${sidebar} 94%,${muted})`), selector)
      const runtimeSelector = selector.replace(':root', ':root[data-win7-colors-active]')
      const runtime = result.runtime.rules.find(rule => rule.selector === runtimeSelector)
      assert.ok(runtime, runtimeSelector)
      assert.equal(evaluateColor(runtime.declarations[accentId], () => '#336699'), evaluateColor(`color-mix(in srgb,#336699,${sidebar})`), runtimeSelector)
    }
  }
})

test('子树混色同时使用本地底色与已求值的父级别名，强调色不丢失', () => {
  const result = transformWin7Css(':root{--color:red;--alias:var(--color);--card:white}.dark{--color:blue;--card:black}[data-accent=green]{--alias:lime}.dark[data-accent=green],.dark [data-accent=green]{--alias:green}.a{background:color-mix(in srgb,var(--alias),var(--card))}')
  const id = Object.keys(result.report.mixes)[0]
  const subtree = rgb(valuesAt(result.css, '.dark')[id])
  close(subtree.r, .5); close(subtree.g, 0); close(subtree.b, 0)
  const root = rgb(valuesAt(result.css, ':root.dark')[id])
  close(root.r, 0); close(root.b, .5)
  const lightAccent = rgb(valuesAt(result.css, ':where(:root:not(.dark)[data-accent=green]) .dark')[id])
  close(lightAccent.r, 0); close(lightAccent.g, .5)
  const darkAccent = rgb(valuesAt(result.css, ':where(:root.dark[data-accent=green]) .dark')[id])
  close(darkAccent.g, 64 / 255)
})

test('命名根主题与明暗强调色组合求值，同一元素的别名采用主题底色', () => {
  const result = transformWin7Css(`
    :root{--primary:red;--background:white;--alias:var(--background)}
    .dark{--primary:blue;--background:black}
    [data-accent=green]{--primary:lime}
    .dark[data-accent=green],.dark [data-accent=green]{--primary:green}
    :root[data-theme='century-blue']{--paper:#cccccc;--background:var(--paper)}
    :root[data-theme="textured-gray"]{--paper:#333333;--background:var(--paper)}
    .sample{background:color-mix(in srgb,var(--primary) 25%,var(--background));border-color:color-mix(in srgb,var(--primary) 25%,var(--alias))}
  `)
  for (const [theme, surface] of [['century-blue', .8], ['textured-gray', .2]]) {
    for (const [dark, accent, primary] of [[false, false, [1, 0, 0]], [true, false, [0, 0, 1]], [false, true, [0, 1, 0]], [true, true, [0, 128 / 255, 0]]]) {
      const selector = `:root${dark ? '.dark' : ''}${accent ? '[data-accent=green]' : ''}[data-theme=${theme}]`
      for (const id of Object.keys(result.report.mixes)) {
        const actual = rgb(valuesAt(result.css, selector)[id])
        for (const [index, channel] of ['r', 'g', 'b'].entries()) close(actual[channel], primary[index] * .25 + surface * .75)
      }
    }
  }
  assert.equal(analyzeStylesheets([{ file: 'fixture.css', css: result.css }]).summary.total, 0)
})

test('命名主题按根选择器优先级与源码顺序覆盖，不能把后写的低优先级规则当成胜者', () => {
  const theme = ':root[data-theme=custom]{--background:red}'
  const palette = ':root{--background:white;--primary:white}.dark{--background:black}[data-accent=green]{--background:lime}.dark[data-accent=green],.dark [data-accent=green]{--background:blue}'
  const use = '.sample{background:color-mix(in srgb,var(--primary),var(--background))}'
  for (const [css, darkColor] of [[theme + palette, [0.5, 0.5, 1]], [palette + theme, [1, 0.5, 0.5]]]) {
    const result = transformWin7Css(css + use)
    const id = Object.keys(result.report.mixes)[0]
    const light = rgb(valuesAt(result.css, ':root[data-accent=green][data-theme=custom]')[id])
    close(light.r, 1); close(light.g, .5); close(light.b, .5)
    const dark = rgb(valuesAt(result.css, ':root.dark[data-accent=green][data-theme=custom]')[id])
    for (const [index, channel] of ['r', 'g', 'b'].entries()) close(dark[channel], darkColor[index])
  }
})

test('命名主题下的深色子树保留父级别名，并覆盖普通强调色子树的混色', () => {
  const result = transformWin7Css(`
    :root{--primary:red;--alias:var(--primary);--surface:white}
    .dark{--primary:blue;--surface:black}
    [data-accent=green]{--primary:lime}
    .dark[data-accent=green],.dark [data-accent=green]{--primary:green}
    :root[data-theme=custom]{--primary:red}
    .sample{background:color-mix(in srgb,var(--alias),var(--surface))}
  `)
  const id = Object.keys(result.report.mixes)[0]
  const generic = rgb(valuesAt(result.css, ':where(:root:not(.dark)[data-accent=green]) .dark')[id])
  close(generic.g, .5)
  const named = rgb(valuesAt(result.css, ':where(:root:not(.dark)[data-accent=green][data-theme=custom]) .dark')[id])
  close(named.r, .5); close(named.g, 0); close(named.b, 0)
})

test('命名主题的局部颜色按根明暗与强调色展开，不使用其他主题的值', () => {
  const local = ':root[data-theme=ice][data-settings-open] :is(.dialog,.menu)'
  const expression = 'color-mix(in srgb,var(--foreground) 25%,var(--border))'
  const result = transformWin7Css(':root{--foreground:red;--border:white}.dark{--border:black}'
    + '[data-accent=green]{--border:green}.dark[data-accent=green]{--border:lime}'
    + ':root[data-theme=ice]{--foreground:blue}:root[data-theme=other]{--border:yellow}'
    + local + '{--foreground:#404040}.sample{color:' + expression + '}')
  const id = Object.keys(result.report.mixes)[0]
  for (const [root, border] of [
    [':root:not(.dark):not([data-accent])[data-theme=ice]', 'white'],
    [':root.dark:not([data-accent])[data-theme=ice]', 'black'],
    [':root:not(.dark)[data-accent=green][data-theme=ice]', 'green'],
    [':root.dark[data-accent=green][data-theme=ice]', 'lime'],
  ]) {
    assert.equal(valuesAt(result.css, `${local.split(' :is')[0]}:where(${root}) :is(.dialog,.menu)`)[id],
      evaluateColor(expression, name => name === '--foreground' ? '#404040' : border))
  }
  assert.equal(valuesAt(result.css, ':root[data-theme=ice]')[id],
    evaluateColor(expression, name => name === '--foreground' ? 'blue' : 'white'))
  assert.equal(analyzeStylesheets([{ file: 'fixture.css', css: result.css }]).summary.total, 0)
})

test('命名主题局部混色的运行时规则保留本地字色和动态根边框', () => {
  const local = ':root[data-theme=ice][data-settings-open] .dialog'
  const result = transformWin7Css(':root{--foreground:red;--border:white}.dark{--border:black}'
    + ':root[data-theme=ice]{--foreground:blue}' + local + '{--foreground:#404040}'
    + '.sample{color:color-mix(in srgb,var(--foreground) 25%,var(--border))}',
  { runtimeVariables: ['--foreground', '--border'] })
  const id = Object.keys(result.report.mixes)[0]
  const selector = ':root[data-win7-colors-active][data-theme=ice][data-settings-open]:where(:root:not(.dark)[data-theme=ice]) .dialog'
  const rule = result.runtime.rules.find(rule => rule.selector === selector)
  assert.ok(rule)
  assert.match(rule.declarations[id], /#404040/)
  assert.match(rule.declarations[id], /var\(--w7-runtime-border\)/)
  assert.doesNotMatch(rule.declarations[id], /--w7-runtime-foreground/)
  assert.equal(evaluateColor(rule.declarations[id], () => 'green'),
    evaluateColor('color-mix(in srgb,#404040 25%,green)'))
})

test('同主题的并列局部选择器按独立规则转换，保留函数内逗号与运行时颜色', () => {
  const a = ':root[data-theme=ice] .expert'
  const b = ':root[data-theme=ice][data-settings-open] :is(.dialog,.menu)'
  const props = '{--foreground:#404040}'
  const build = local => transformWin7Css(':root{--foreground:red;--border:white}.dark{--border:black}'
    + ':root[data-theme=ice]{--foreground:blue}' + local
    + '.sample{color:color-mix(in srgb,var(--foreground) 32%,var(--border))}', { runtimeVariables: ['--border'] })
  const grouped = build(a + ',' + b + props), separate = build(a + props + b + props)
  assert.equal(grouped.css, separate.css)
  assert.deepEqual(grouped.runtime, separate.runtime)
})

test('普通局部颜色依赖主题时仍拒绝猜测', () => {
  assert.throws(() => transformWin7Css(':root{--foreground:red;--border:white}.dark{--border:black}:root[data-theme=missing] .dialog{--foreground:blue}.sample{color:color-mix(in srgb,var(--foreground),var(--border))}'), /Local theme has no root definition/)
  assert.throws(() => transformWin7Css(':root{--primary:red;--background:white}.dark{--primary:blue}.local{--background:gray}.sample{color:color-mix(in srgb,var(--primary),var(--background))}'), /Local color requires explicit theme rules/)
})

test('经审查的缺失变量可取字面量回退，新增定义时强制复核', () => {
  const options = { knownMissing: new Set(['--success']) }
  assert.doesNotThrow(() => transformWin7Css('.x{color:color-mix(in srgb,var(--success,#16a34a),transparent)}',options))
  assert.throws(() => transformWin7Css(':root{--success:green}.x{color:color-mix(in srgb,var(--success,#16a34a),transparent)}',options), /now has a definition/)
})

test('构建生成的混色探测使用已转换的增强定义，保留源码顺序与样式层', () => {
  const palette = ':root{--primary:red;--primary-hover:var(--primary)}.dark{--primary:blue}'
  const definition = ':root{--primary-hover:color-mix(in oklab,var(--primary) 80%,transparent)}'
  const use = '.sample{background:color-mix(in srgb,var(--primary-hover) 50%,transparent)}'
  for (const condition of ['(color:color-mix(in lab,red,red))', '( color: color-mix( in lab, red, red ) )']) {
    const enhanced = `@supports ${condition}{${definition}}`
    for (const layer of [false, true]) {
      for (const [source, alpha] of [[palette + enhanced, .4], [enhanced + palette, .5]]) {
        const css = source + use
        const result = transformWin7Css(layer ? `@layer theme{${css}}` : css)
        const id = Object.entries(result.report.mixes).find(([, expression]) => expression.includes('var(--primary-hover)'))[0]
        const light = rgb(valuesAt(result.css, ':root')[id])
        close(light.r, 1); close(light.alpha, alpha)
        const dark = rgb(valuesAt(result.css, ':root.dark')[id])
        close(dark.b, 1); close(dark.alpha, alpha)
        assert.equal(analyzeStylesheets([{ file: 'optimized.css', css: result.css }]).summary.total, 0)
        const output = postcss.parse(result.css)
        const guards = []
        output.walkAtRules('supports', rule => guards.push(rule))
        assert.equal(guards.length, 0)
        output.walkDecls('--primary-hover', decl => assert.equal(decl.parent.parent.type, layer ? 'atrule' : 'root'))
      }
    }
  }
})

test('混色探测不能消除外层条件、跨层覆盖或 important，也不能放行未知探测', () => {
  const palette = ':root{--primary:red;--primary-hover:var(--primary)}'
  const definition = ':root{--primary-hover:color-mix(in oklab,var(--primary) 80%,transparent)}'
  const guard = `@supports(color:color-mix(in lab,red,red)){${definition}}`
  const use = '.sample{background:color-mix(in srgb,var(--primary-hover),transparent)}'
  for (const condition of ['@media(min-width:10px)', '@supports(display:grid)', '@container(min-width:10px)']) {
    assert.throws(() => transformWin7Css(palette + `${condition}{${guard}}` + use), /explicit cascade support/)
  }
  for (const condition of [
    'not (color:color-mix(in lab,red,red))',
    '(color:color-mix(in lab,red,red)) and (display:grid)',
    '(color:color-mix(in lab,red,red)) or (display:grid)',
    '(color:color-mix(in lab,red,blue))',
  ]) assert.throws(() => transformWin7Css(palette + `@supports ${condition}{${definition}}` + use), /explicit cascade support/)
  assert.throws(() => transformWin7Css(palette + guard.replace('80%,transparent)', '80%,transparent)!important') + use), /explicit cascade support/)
  assert.throws(() => transformWin7Css(palette + `@layer theme{${guard}}` + use), /spans cascade layers/)
})

test('有条件、注册或 important 的颜色来源不被错误地展开成全局值', () => {
  const use = '.x{color:color-mix(in srgb,var(--alias),transparent)}'
  const alias = ':root{--alias:var(--color)}'
  for (const definition of ['@media (min-width:10px){:root{--color:red}}', ':root{--color:red!important}', '@property --color{syntax:"<color>";inherits:false;initial-value:red}']) {
    assert.throws(() => transformWin7Css(definition + alias + use), /explicit cascade support/)
  }
  assert.doesNotThrow(() => transformWin7Css('@layer theme{:root{--color:red}}' + alias + use))
})

test('跨层覆盖与匿名层必须显式拒绝，单层重开仍按源码顺序取值', () => {
  const use = ':root{--alias:var(--color)}.x{color:color-mix(in srgb,var(--alias),transparent)}'
  for (const definitions of [
    ':root{--color:red}@layer theme{:root{--color:blue}}',
    '@layer high,low;@layer low{:root{--color:red}}@layer high{:root{--color:blue}}',
  ]) assert.throws(() => transformWin7Css(definitions + use), /spans cascade layers/)
  for (const definitions of ['@layer{:root{--color:red}}', '@layer outer{@layer inner{:root{--color:red}}}']) {
    assert.throws(() => transformWin7Css(definitions + use), /explicit cascade support/)
  }
  const result = transformWin7Css('@layer theme{:root{--color:red}}@layer theme{:root{--color:blue}}' + use)
  const id = Object.keys(result.report.mixes)[0]
  close(rgb(valuesAt(result.css, ':root')[id]).b, 1)
})

test('条件中的混色改成受支持颜色；未知继承色与布局不会静默删除', () => {
  const result = transformWin7Css('@supports (color:color-mix(in lab,red,red)){.x{color:oklch(.5 0 0)}}')
  assert.equal(analyzeStylesheets([{file:'fixture.css',css:result.css}]).summary.total,0)
  assert.throws(() => transformWin7Css('.new-component{background:color-mix(in srgb,currentColor,transparent)}'), /explicit fallback/)
  assert.throws(() => transformWin7Css('.new-component{grid-template-columns:subgrid}'), /reviewed layout/)
  assert.throws(() => transformWin7Css('.new-component{height:1lh}'), /reviewed line height/)
})

test('滚动条和文本占位色回退保持节点类型与显式颜色透明度', () => {
  const result = transformWin7Css(':root{--foreground:red}.x{scrollbar-width:thin;scrollbar-color:color-mix(in srgb,var(--foreground),transparent) transparent}::placeholder{color:color-mix(in oklab,currentColor 50%,transparent)}.specific::placeholder{color:red}')
  assert.equal(valuesAt(result.css,'.x::-webkit-scrollbar').width,'6px')
  assert.equal(valuesAt(result.css,'::placeholder').opacity,'.5')
  assert.equal(valuesAt(result.css,'.specific::placeholder').opacity,'1')
})

test('固定尺寸输入框保留显式高度，未指定高度时恢复原生高度', () => {
  const { css } = transformWin7Css('.expert textarea{field-sizing:fixed;height:240px}.field-sizing-content{field-sizing:content}')
  assert.match(css, /\.expert textarea\{--w7-field-height:auto;height:240px\}/)
  assert.match(css, /\.field-sizing-content\{--w7-field-height:var\(--legacy-field-height, auto\)\}/)
  assert.throws(() => transformWin7Css('textarea{field-sizing:unknown}'), /Unsupported field sizing/)
})

test('滚动条 auto 颜色重置不沿用祖先的兼容颜色', () => {
  const result = transformWin7Css(':root{scrollbar-color:red blue}.sidebar-content{scrollbar-width:auto;scrollbar-color:auto}.sidebar-content::-webkit-scrollbar{width:6px;height:6px}.sidebar-content::-webkit-scrollbar-thumb{background:red}')
  const list = valuesAt(result.css, '.sidebar-content')
  assert.equal(list['--w7-scrollbar-thumb'], 'initial')
  assert.equal(list['--w7-scrollbar-track'], 'initial')
  assert.equal(valuesAt(result.css, '.sidebar-content::-webkit-scrollbar').width, '6px')
  assert.equal(analyzeStylesheets([{ file: 'fixture.css', css: result.css }]).summary.total, 0)
})

test('带类名的 placeholder 继承 currentColor 时按百分比换成透明度', () => {
  const result = transformWin7Css('.design-canvas-markup-editor-field::placeholder{color:color-mix(in oklab,currentColor 40%,transparent)}')
  const placeholder = valuesAt(result.css,'.design-canvas-markup-editor-field::placeholder')
  assert.equal(placeholder.color,'inherit')
  assert.equal(placeholder.opacity,'.4')
  // 没有显式百分比的写法仍需人工确认，不能被静默吞掉
  assert.throws(() => transformWin7Css('.x::placeholder{color:color-mix(in oklab,currentColor,transparent)}'), /explicit fallback/)
})
