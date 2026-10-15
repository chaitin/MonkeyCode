/**
 * [INPUT]: 依赖 PostCSS 样式树、CSS 值解析器与构建产物正文。
 * [OUTPUT]: 提供 Chromium 108 特性表、变量来源索引、颜色分类与版本化报告。
 * [POS]: CSS 检查与后续 P3 后处理共用的分析层；只收集证据，不改写样式或推断完整级联。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import postcss from 'postcss'
import valueParser from 'postcss-value-parser'

export const REPORT_VERSION = 1
export const TARGET = { browser: 'chromium', version: 108 }
export const FEATURES = {
  oklch: { group: 'color', action: 'evaluate-color' },
  oklab: { group: 'color', action: 'evaluate-color' },
  'color-mix': { group: 'color', action: 'classify-inputs' },
  'scrollbar-width': { group: 'property', action: 'fallback-style' },
  'scrollbar-color': { group: 'property', action: 'fallback-style' },
  'field-sizing': { group: 'property', action: 'fallback-layout' },
  subgrid: { group: 'value', action: 'fallback-layout' },
  lh: { group: 'unit', action: 'fallback-layout' },
  popover: { group: 'selector', action: 'review-component' },
}
export const MIX_CLASSES = ['static', 'variables', 'current-color', 'unknown-variables']
const PROPERTIES = ['scrollbar-width', 'scrollbar-color', 'field-sizing']
const CSS_WIDE = /^(initial|inherit|unset|revert|revert-layer)$/i
const sorted = values => [...values].sort()
const decode = (value, selector = false) => value.replace(/\\(?:([\da-f]{1,6})\s?|([^\r\n\f]))/gi, (_match, hex, char) => {
  const code = hex ? Number.parseInt(hex, 16) : 0
  const decoded = hex ? code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd' : char
  // 转义标点属于标识符，不能被重新解释为选择器分隔符。
  return selector && !/[\w-]/.test(decoded) ? '_' : decoded
})
const identifier = value => decode(value).toLowerCase()
const maskStrings = value => value.replace(/\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, match => ' '.repeat(match.length))

function position(node) {
  const context = []
  let selector = null
  for (let parent = node.type === 'rule' || node.type === 'atrule' ? node : node.parent; parent; parent = parent.parent) {
    if (parent.type === 'rule') {
      selector ??= parent.selector
      context.unshift({ type: 'rule', selector: parent.selector })
    }
    if (parent.type === 'atrule') context.unshift({ type: 'atrule', name: parent.name, params: parent.params })
  }
  const { line, column, offset } = node.source?.start ?? {}
  return { selector, context, location: { line, column, offset } }
}

/** 保留所有候选定义及其作用域；定义存在不等于每个使用点都能继承到。 */
export function collectCustomProperties(stylesheets) {
  const definitions = new Map()
  for (const { file, root } of stylesheets) root.walkDecls(decl => {
    const property = decode(decl.prop)
    const registration = decl.parent.type === 'atrule' && identifier(decl.parent.name) === 'property'
    const name = property.startsWith('--') ? property : registration && identifier(property) === 'initial-value' ? decode(decl.parent.params.trim()) : null
    if (!name?.startsWith('--')) return
    const entries = definitions.get(name) ?? []
    entries.push({ file, value: decl.value, important: Boolean(decl.important), kind: registration ? 'registration' : 'declaration', ...position(decl) })
    definitions.set(name, entries)
  })
  return definitions
}

/** 向后处理器暴露输入分类，不把“找到定义”冒充主题级联已经求值。 */
export function classifyColorMix(expression, definitions) {
  const variables = new Set(), unknownVariables = new Set(), reasons = new Set()
  let currentColor = false
  function inspect(nodes, visiting = new Set(), owner) {
    for (const node of nodes) {
      const name = identifier(node.value)
      if (node.type === 'word' && name === 'currentcolor') currentColor = true
      if (node.type !== 'function' || name === 'url') continue
      if (name === 'var') {
        const first = node.nodes.find(item => item.type !== 'space' && item.type !== 'comment')
        const variable = first?.type === 'word' ? decode(first.value) : ''
        variables.add(variable)
        const sources = definitions.get(variable)
        if (!sources?.length || visiting.has(variable)) {
          unknownVariables.add(variable)
          reasons.add(`${visiting.has(variable) ? 'cycle' : 'missing-definition'}:${variable}`)
        } else {
          const next = new Set(visiting).add(variable)
          for (const source of sources) {
            const nodes = valueParser(source.value).nodes
            const tokens = nodes.filter(item => item.type !== 'space' && item.type !== 'comment')
            if (tokens.length === 1 && tokens[0].type === 'word' && CSS_WIDE.test(identifier(tokens[0].value))) {
              unknownVariables.add(variable)
              reasons.add(`cascade-keyword:${variable}`)
            } else inspect(nodes, next, variable)
          }
        }
        // 缺失变量即使有回退值也不能证明作用域；回退本身还可能依赖未知变量。
        const comma = node.nodes.findIndex(item => item.type === 'div' && item.value === ',')
        if (comma >= 0) inspect(node.nodes.slice(comma + 1), visiting, owner)
      } else {
        if (name === 'attr' || name === 'env') {
          if (owner) unknownVariables.add(owner)
          reasons.add(`dynamic-function:${name}`)
        }
        inspect(node.nodes, visiting, owner)
      }
    }
  }
  inspect(typeof expression === 'string' ? valueParser(expression).nodes : [expression])
  const classification = currentColor ? 'current-color' : reasons.size ? 'unknown-variables' : variables.size ? 'variables' : 'static'
  return {
    classification,
    variables: sorted(variables),
    unknownVariables: sorted(unknownVariables),
    currentColor,
    reasons: sorted(reasons),
    // CSS 报告不读取内联 style，也不解算继承、条件规则和选择器优先级。
    requiresCascade: variables.size > 0,
  }
}

function popoverSelector(value) {
  const source = decode(maskStrings(value), true).toLowerCase()
  return /:popover-open(?![\w-])|\[\s*popover(?:targetaction|target)?\s*(?:[~|^$*]?=|\])/i.test(source)
}

function scanStylesheet({ file, root }, definitions) {
  const findings = []
  function add(node, feature, detail = {}) {
    findings.push({ file, feature, ...position(node), ...detail })
  }
  function scanValue(node, value, role, property) {
    valueParser(value).walk(part => {
      const name = identifier(part.value)
      if (part.type === 'function' && name === 'url') return false
      const detail = { role, property, value, expression: valueParser.stringify(part), valueRange: { start: part.sourceIndex, end: part.sourceEndIndex } }
      if (part.type === 'function' && ['oklch', 'oklab', 'color-mix'].includes(name)) {
        add(node, name, { ...detail, ...(name === 'color-mix' ? classifyColorMix(part, definitions) : {}) })
      }
      if (part.type !== 'word') return
      if (/^[+-]?(?:\d*\.\d+|\d+\.?\d*)(?:e[+-]?\d+)?lh$/i.test(name)) add(node, 'lh', detail)
      if (name === 'subgrid' && (property?.startsWith('--') || /^grid-template-(columns|rows)$/.test(property ?? '') || role === 'condition' && /grid-template-(columns|rows)\s*:/.test(value))) add(node, 'subgrid', detail)
    })
  }
  root.walkDecls(decl => {
    const decodedProperty = decode(decl.prop)
    const property = decodedProperty.startsWith('--') ? decodedProperty : decodedProperty.toLowerCase()
    if (PROPERTIES.includes(property)) add(decl, property, { role: 'declaration', property, value: decl.value })
    scanValue(decl, decl.value, 'declaration', property)
  })
  root.walkRules(rule => {
    if (popoverSelector(rule.selector)) add(rule, 'popover', { role: 'selector', expression: rule.selector })
  })
  root.walkAtRules(rule => {
    scanValue(rule, rule.params, 'condition', null)
    const params = identifier(maskStrings(rule.params))
    for (const match of params.matchAll(/\(\s*(scrollbar-width|scrollbar-color|field-sizing)\s*:/g)) {
      add(rule, match[1], { role: 'condition', property: match[1], value: rule.params })
    }
    if (popoverSelector(rule.params)) add(rule, 'popover', { role: 'condition', expression: rule.params })
  })
  return findings
}

/** 输入为所有 CSS 文件，跨文件收集变量；解析失败也进入报告。 */
export function analyzeStylesheets(inputs) {
  const stylesheets = [], errors = []
  for (const { file, css } of inputs) {
    try { stylesheets.push({ file, root: postcss.parse(css, { from: file }) }) }
    catch (error) { errors.push({ file, kind: 'parse-error', message: error.reason ?? error.message, line: error.line, column: error.column }) }
  }
  const definitions = collectCustomProperties(stylesheets)
  const findings = stylesheets.flatMap(sheet => scanStylesheet(sheet, definitions))
  const byFeature = Object.fromEntries(Object.keys(FEATURES).map(name => [name, 0]))
  const colorMix = Object.fromEntries(MIX_CLASSES.map(name => [name, 0]))
  const byRole = { declaration: 0, condition: 0, selector: 0 }
  for (const finding of findings) {
    byRole[finding.role]++
    byFeature[finding.feature]++
    if (finding.feature === 'color-mix') colorMix[finding.classification]++
  }
  return {
    schemaVersion: REPORT_VERSION,
    target: TARGET,
    files: inputs.map(input => input.file),
    summary: { total: findings.length, byFeature, colorMix, byRole },
    findings,
    customProperties: Object.fromEntries([...definitions].sort(([a], [b]) => a.localeCompare(b))),
    errors,
  }
}
