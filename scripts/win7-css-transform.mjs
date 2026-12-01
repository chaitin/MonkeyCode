/**
 * [INPUT]: 依赖 PostCSS、P1 变量来源索引、颜色求值与已审查的回退策略。
 * [OUTPUT]: 转换 Chromium 108 样式，组合默认浅色根规则、命名主题与深浅色壁纸状态，并保留命名主题内单个或并列局部选择器的静态与运行时混色。
 * [POS]: 构建后转换核心；保留根选择器优先级与变量继承，动态值采用显式默认值，未知级联仍拒绝。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createHash } from 'node:crypto'
import postcss from 'postcss'
import valueParser from 'postcss-value-parser'
import { collectCustomProperties } from './win7-css.mjs'
import { applyFallbacks } from './win7-css-fallbacks.mjs'
import { directVariables, evaluateColor, expandVariables } from './win7-css-colors.mjs'

const mixId = expression => '--w7-mix-' + createHash('sha256').update(expression).digest('hex').slice(0, 12)
const globalSelector = selector => postcss.list.comma(selector).every(part => [':root', ':host'].includes(part))
const accentName = selector => /^\[data-accent=(?:['"])?([\w-]+)(?:['"])?\]$/.exec(selector)?.[1]
const themeName = selector => /^:root\[data-theme=(?:['"])?([\w-]+)(?:['"])?\]$/.exec(selector)?.[1]
const scopedTheme = selector => /^(:root\[data-theme=(?:['"])?([\w-]+)(?:['"])?\](?:\[[^\]]+\])*)\s+([\s\S]+)$/.exec(selector)
const tuple = value => /^[-+.\d]+(?:deg)?\s+[-+.\d]+%\s+[-+.\d]+%(?:\s+[\d.]+%)?$/.test(value ?? '')

function declarations(rule) {
  return new Map(rule.nodes.filter(node => node.type === 'decl' && node.prop.startsWith('--')).map(node => [node.prop, node.value]))
}
const merge = (...maps) => new Map(maps.flatMap(map => [...map]))

function themeContexts(root, options, rootOverrides = new Map()) {
  const dark = new Map(), accents = new Map(), darkAccents = new Map(), themes = new Set(), locals = [], rootRules = []
  root.walkRules(rule => {
    const values = declarations(rule)
    if (!values.size) return
    const selector = rule.selector
    if (globalSelector(selector)) rootRules.push({ specificity: 1, values })
    else if (selector === ':root:not(.dark):not([data-theme])') {
      // :not 的参数计入优先级；该根规则只在未选命名主题的浅色模式生效。
      rootRules.push({ specificity: 3, defaultLight: true, values })
    } else if (selector === '.dark' || selector === ':root.dark') {
      if (selector === '.dark') for (const [name, value] of values) dark.set(name, value)
      rootRules.push({ specificity: selector === '.dark' ? 1 : 2, dark: true, values })
    } else if (accentName(selector)) {
      const name = accentName(selector)
      accents.set(name, { selector, values: merge(accents.get(name)?.values ?? new Map(), values) })
      rootRules.push({ specificity: 1, accent: name, values })
    } else if (themeName(selector)) {
      const name = themeName(selector)
      themes.add(name)
      rootRules.push({ specificity: 2, theme: name, values })
    }
    else if (/^html(?::root)?\[data-custom-background\](?:\.dark)?$/.test(selector)) {
      const night = selector.endsWith('.dark')
      rootRules.push({ specificity: (selector.includes(':root') ? 2 : 1) + Number(night), types: 1, wallpaper: true, dark: night, values })
    }
    else {
      const name = /data-accent=(?:['"])?([\w-]+)/.exec(selector)?.[1]
      if (name && selector.includes('.dark')) {
        darkAccents.set(name, { selector, values: merge(darkAccents.get(name)?.values ?? new Map(), values) })
        rootRules.push({ specificity: 2, dark: true, accent: name, values })
      }
      else locals.push({ rule, values })
    }
  })
  // 同一元素上的声明一起求值；从父元素取得的别名已经求值，不能用子元素的颜色重算。
  const values = (own, parent) => {
    const lookup = name => own.has(name) ? own.get(name) : parent?.get(name)
    return {
      has: name => own.has(name) || Boolean(parent?.has(name)),
      get: name => {
        const raw = lookup(name)
        return raw === undefined ? undefined : expandVariables(raw, lookup, options)
      },
    }
  }
  // 先比较类与属性，再比较 html 类型选择器；稳定排序保留同优先级的源码顺序。
  // 命名主题与深色强调色优先级相同，不能固定让其中一方最后覆盖。
  rootRules.sort((a, b) => a.specificity - b.specificity || (a.types ?? 0) - (b.types ?? 0))
  const rootValues = ({ dark: night = false, accent, theme, wallpaper = false } = {}) => values(merge(...rootRules
    .filter(rule => (!rule.defaultLight || (!night && !theme)) && (!rule.dark || night) && (!rule.accent || rule.accent === accent) && (!rule.theme || rule.theme === theme) && (!rule.wallpaper || wallpaper))
    .map(rule => rule.values), rootOverrides))
  const lightRoot = rootValues(), darkRoot = rootValues({ dark: true })
  const darkScope = { selector: '.dark', values: values(dark, lightRoot), changed: dark }
  const contexts = [{ selector: ':root', values: lightRoot }, darkScope, { selector: ':root.dark', values: darkRoot }]
  const roots = [{ selector: ':root.dark:not([data-accent])', values: darkRoot, reference: darkScope }]
  const variants = [
    { selector: ':root', scope: ':root:not(.dark):not([data-accent])', state: {} },
    { selector: ':root.dark', scope: ':root.dark:not([data-accent])', state: { dark: true } },
  ]
  for (const [name, light] of accents) {
    const night = darkAccents.get(name)
    if (!night) throw new Error(`Accent has no dark counterpart: ${name}`)
    const lightAccent = rootValues({ accent: name }), darkAccent = rootValues({ dark: true, accent: name })
    contexts.push({ selector: light.selector, values: values(light.values, lightRoot), changed: light.values })
    contexts.push({ selector: ':root' + light.selector, values: lightAccent })
    contexts.push({ selector: night.selector, values: values(merge(light.values, night.values), darkRoot), changed: merge(light.values, night.values) })
    contexts.push({ selector: ':root.dark' + light.selector, values: darkAccent })
    roots.push({ selector: ':root:not(.dark)' + light.selector, values: lightAccent, reference: darkScope }, { selector: ':root.dark' + light.selector, values: darkAccent, reference: darkScope })
    variants.push(
      { selector: ':root' + light.selector, scope: ':root:not(.dark)' + light.selector, state: { accent: name } },
      { selector: ':root.dark' + light.selector, scope: ':root.dark' + light.selector, state: { dark: true, accent: name } },
    )
  }
  const rootVariants = [...variants]
  for (const theme of themes) {
    const attribute = `[data-theme=${theme}]`
    for (const variant of variants) {
      const resolved = rootValues({ ...variant.state, theme })
      contexts.push({ selector: variant.selector + attribute, values: resolved })
      // 普通强调色子树规则也会命中；即使等于默认深色值，命名主题仍须显式覆盖。
      roots.push({ selector: variant.scope + attribute, values: resolved })
      rootVariants.push({ selector: variant.selector + attribute, scope: variant.scope + attribute, state: { ...variant.state, theme } })
    }
  }
  const localContexts = rootVariants.map(variant => ({ ...variant, values: rootValues(variant.state) }))
  if (rootRules.some(rule => rule.wallpaper)) {
    for (const variant of rootVariants) {
      const attribute = '[data-custom-background]'
      const resolved = rootValues({ ...variant.state, wallpaper: true })
      contexts.push({ selector: variant.selector + attribute, values: resolved })
      roots.push({ selector: variant.scope + attribute, values: resolved })
      localContexts.push({ ...variant, scope: variant.scope + attribute, values: resolved })
    }
  }
  // 子树 .dark 同时使用本地底色和继承的强调色；只补充与默认规则不同的混色。
  // :where 不提高优先级，子树自己的 data-accent 仍按原选择器覆盖。
  for (const parent of roots) contexts.push({ selector: `:where(${parent.selector}) .dark`, values: values(dark, parent.values), changed: dark, reference: parent.reference })
  return { contexts, locals, localContexts }
}

/** knownMissing 仅允许经源码审查确认不存在定义的变量使用字面量回退。 */
export function transformWin7Css(css, { file = 'input.css', legacyCss = '', knownMissing = new Set(), runtimeVariables = [], runtimeDefaults = {} } = {}) {
  const root = postcss.parse(css, { from: file })
  const fallbackChanges = applyFallbacks(root, legacyCss)
  // 只拆顶层选择器列表，保留 :is() 参数里的逗号和各分支的主题条件。
  root.walkRules(rule => {
    const parts = rule.selectors
    if (parts.length < 2 || !parts.every(scopedTheme) || !declarations(rule).size) return
    for (const selector of parts.slice(0, -1)) rule.cloneBefore({ selector })
    rule.selector = parts.at(-1)
  })
  const definitions = collectCustomProperties([{ file, root }])
  for (const name of knownMissing) if (definitions.has(name)) throw new Error(`Previously absent variable now has a definition; review its fallback: ${name}`)
  for (const name of Object.keys(runtimeDefaults)) {
    if (!runtimeVariables.includes(name) || definitions.has(name)) throw new Error(`Runtime default requires an undefined registered variable: ${name}`)
  }
  const { contexts, locals, localContexts } = themeContexts(root, { knownMissing }, new Map(Object.entries(runtimeDefaults)))
  // 独立命名占位保留根元素的已求值别名，子树覆盖同名变量时不能改变继承值。
  const runtimeNames = new Map(runtimeVariables.map(name => [`--w7-runtime-${name.slice(2)}`, name]))
  for (const name of runtimeNames.keys()) if (definitions.has(name)) throw new Error(`Reserved runtime color variable: ${name}`)
  const preserve = new Set(runtimeNames.keys())
  const runtimeThemes = runtimeVariables.length ? themeContexts(root, { knownMissing, preserve },
    new Map([...runtimeNames].map(([symbol, name]) => [name, `var(${symbol})`]))) : { contexts: [], localContexts: [] }
  const runtimeContexts = runtimeThemes.contexts
  const expressions = new Map(), identifiers = new Map(), invalidContexts = [], invalidKeys = new Set()
  let staticColors = 0
  function transformValue(value, condition = false) {
    const parsed = valueParser(value)
    parsed.walk(node => {
      if (node.type !== 'function' || node.value.toLowerCase() === 'url') return node.type === 'function' ? false : undefined
      const name = node.value.toLowerCase()
      if (!['oklch', 'oklab', 'color-mix'].includes(name)) return
      const expression = valueParser.stringify(node)
      let output
      if (name === 'color-mix' && !condition && directVariables(expression).size) {
        const id = mixId(expression)
        if (identifiers.has(id) && identifiers.get(id) !== expression) throw new Error('CSS mix identifier collision')
        identifiers.set(id, expression)
        expressions.set(expression, { id, variables: directVariables(expression) })
        output = `var(${id})`
      } else {
        output = evaluateColor(expression, () => undefined, { knownMissing })
        staticColors++
      }
      node.type = 'word'; node.value = output; delete node.nodes
      return false
    })
    return parsed.toString()
  }
  root.walkDecls(decl => { decl.value = transformValue(decl.value) })
  root.walkAtRules(rule => { rule.params = transformValue(rule.params, true) })
  const dependencies = new Set([...expressions.values()].flatMap(entry => [...entry.variables]))
  for (const name of dependencies) {
    const sources = definitions.get(name) ?? []
    const layers = new Set(sources.map(definition => JSON.stringify(definition.context.filter(entry => entry.type === 'atrule' && entry.name === 'layer').map(entry => entry.params))))
    // 当前只展开单层内的主题。跨层覆盖不能按源码先后决定胜者。
    if (layers.size > 1) throw new Error(`Color definition spans cascade layers: ${name}`)
    for (const definition of sources) {
      const layer = definition.context.filter(entry => entry.type === 'atrule' && entry.name === 'layer')
      if (layer.length > 1 || layer.some(entry => !entry.params.trim())) throw new Error(`Color definition needs explicit cascade support: ${name}: nested or anonymous layer`)
      // 条件、注册属性与 important 会改变级联；当前主题求值器不能将它们当成普通覆盖。
      if (definition.important || definition.kind === 'registration' || definition.context.some(entry => entry.type === 'atrule' && entry.name !== 'layer')) {
        throw new Error(`Color definition needs explicit cascade support: ${name}: ${definition.selector ?? definition.kind}`)
      }
      for (const nested of directVariables(definition.value)) dependencies.add(nested)
    }
  }
  const generated = []
  for (const context of contexts) {
    const rule = postcss.rule({ selector: context.selector })
    context.mixes = new Map()
    for (const [expression, { id, variables }] of expressions) {
      if (context.changed && ![...variables].some(name => context.changed.has(name))) continue
      try {
        const value = evaluateColor(expression, name => context.values.get(name), { knownMissing })
        context.mixes.set(id, value)
        if (context.reference?.mixes.get(id) !== value) rule.append({ prop: id, value })
      }
      catch (error) {
        // 局部变量没有全局值时保持未定义；仅由真正定义它的规则提供混色。
        if (error.code === 'UNKNOWN_VARIABLE' && definitions.has(error.value) && !context.values.has(error.value)) continue
        throw new Error(`${file}: ${context.selector}: ${expression}: ${error.message}`, { cause: error })
      }
    }
    if (rule.nodes.length) generated.push(rule)
  }
  const localRuntimeRules = []
  for (const { rule, values } of locals) {
    // 只展开明确限定命名主题的根后代；任意子树级联仍须显式适配。
    const scoped = postcss.list.comma(rule.selector).length === 1
      ? scopedTheme(rule.selector)
      : null
    const selectorFor = (context, runtime = false) => `${scoped[1]}:where(${runtime ? context.scope.replace(':not([data-accent])', '') : context.scope}) ${scoped[3]}`
    const overrides = new Map()
    const candidates = scoped ? localContexts.filter(context => context.state.theme === scoped[2]) : contexts
    for (const [expression, { id, variables }] of expressions) {
      if (![...variables].some(name => values.has(name))) continue
      if (scoped && !candidates.length) throw new Error(`Local theme has no root definition: ${rule.selector}`)
      const resolved = new Map()
      for (const context of candidates) {
        try { resolved.set(context, evaluateColor(expression, name => values.get(name) ?? context.values.get(name), { knownMissing })) }
        catch (error) {
          if (error.code === 'UNKNOWN_VARIABLE' && definitions.has(error.value)) continue
          // Markdown 的 HSL 三元组不是独立颜色。原表达式在该作用域无效，保留相同的无效值语义。
          if (error.code === 'INVALID_COLOR' && (tuple(error.value) || tuple(error.stop))) {
            resolved.set(context, 'initial')
            const detail = { selector: rule.selector, expression, value: error.stop ?? error.value }
            const key = JSON.stringify(detail)
            if (!invalidKeys.has(key)) { invalidKeys.add(key); invalidContexts.push(detail) }
          } else throw new Error(`${file}: ${rule.selector}: ${expression}: ${error.message}`, { cause: error })
        }
      }
      const colors = new Set(resolved.values())
      if (colors.size > 1) {
        if (!scoped) throw new Error(`Local color requires explicit theme rules: ${rule.selector}: ${expression}`)
        for (const [context, value] of resolved) {
          const selector = selectorFor(context)
          if (!overrides.has(selector)) overrides.set(selector, postcss.rule({ selector }))
          overrides.get(selector).append({ prop: id, value })
        }
      } else if (colors.size) rule.append({ prop: id, value: [...colors][0] })
      if (scoped) {
        for (const context of runtimeThemes.localContexts.filter(context => context.state.theme === scoped[2])) {
          const expanded = expandVariables(expression, name => values.get(name) ?? context.values.get(name), { knownMissing, preserve })
          if ([...directVariables(expanded)].some(name => preserve.has(name))) {
            localRuntimeRules.push({ selector: runtimeSelector(selectorFor(context, true)), declarations: { [id]: expanded } })
          }
        }
      }
    }
    if (overrides.size) rule.after([...overrides.values()])
  }
  root.append(generated)
  const runtimeRules = []
  for (const context of runtimeContexts) {
    const selector = runtimeSelector(context.selector)
    if (!selector) continue
    const declarations = {}
    for (const [expression, { id, variables }] of expressions) {
      if (context.changed && ![...variables].some(name => context.changed.has(name))) continue
      try {
        const expanded = expandVariables(expression, name => context.values.get(name), { knownMissing, preserve })
        if ([...directVariables(expanded)].some(name => preserve.has(name))) declarations[id] = expanded
      } catch (error) {
        if (error.code === 'UNKNOWN_VARIABLE' && definitions.has(error.value)) continue
        throw error
      }
    }
    if (Object.keys(declarations).length) runtimeRules.push({ selector, declarations })
  }
  runtimeRules.push(...localRuntimeRules)
  return { css: root.toString(), runtime: { variables: Object.fromEntries(runtimeNames), defaults: runtimeDefaults, rules: runtimeRules }, report: { file, staticColors, mixes: Object.fromEntries([...expressions].map(([value, { id }]) => [id, value])), contexts: contexts.map(context => context.selector), fallbackChanges, invalidContexts } }
}

/** 适配器仅在自定义主题色或壁纸启用时标记根元素，预设主题的壁纸也需要动态混色。 */
function runtimeSelector(selector) {
  if (selector.startsWith(':root')) {
    return selector.replace(':root', ':root[data-win7-colors-active]')
  }
  if (selector.startsWith(':where(:root')) {
    return selector.replace(':not([data-accent])', '').replace(':root', ':root[data-win7-colors-active]')
  }
  return postcss.list.comma(selector).map(part => `:where(:root[data-win7-colors-active]) ${part}`).join(',')
}
