/**
 * [INPUT]: 依赖 CSS 值语法树、Culori 颜色转换与调用方提供的变量查找。
 * [OUTPUT]: 展开静态变量或保留运行时占位，求值带单位校验的百分比与预乘 alpha 混色；端点保留原色，输出 sRGB。
 * [POS]: Win7 CSS 后处理的纯颜色层；未知变量、循环和不支持的表达式明确失败。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import valueParser from 'postcss-value-parser'
import { parse, converter, interpolateWithPremultipliedAlpha, toGamut } from 'culori'

export class ColorEvaluationError extends Error {
  constructor(code, value) { super(`${code}: ${value}`); this.code = code; this.value = value }
}
const significant = nodes => nodes.filter(node => node.type !== 'space' && node.type !== 'comment')
const serialize = nodes => valueParser.stringify(nodes).trim()
const replace = (node, value) => { node.type = 'word'; node.value = value; delete node.nodes }

export function directVariables(value) {
  const names = new Set()
  valueParser(value).walk(node => {
    if (node.type === 'function' && node.value.toLowerCase() === 'var') {
      const first = significant(node.nodes)[0]
      if (first?.type === 'word') names.add(first.value)
    }
  })
  return names
}

export function expandVariables(value, lookup, { knownMissing = new Set(), visiting = new Set(), preserve = new Set() } = {}) {
  const parsed = valueParser(value)
  parsed.walk(node => {
    if (node.type !== 'function' || node.value.toLowerCase() !== 'var') return
    const first = significant(node.nodes)[0]
    const name = first?.type === 'word' ? first.value : ''
    if (!name.startsWith('--')) throw new ColorEvaluationError('INVALID_VARIABLE', serialize(node.nodes))
    if (preserve.has(name)) return false
    if (visiting.has(name)) throw new ColorEvaluationError('CYCLIC_VARIABLE', name)
    let raw = lookup(name)
    if (raw === undefined) {
      const comma = node.nodes.findIndex(part => part.type === 'div' && part.value === ',')
      if (comma < 0 || !knownMissing.has(name)) throw new ColorEvaluationError('UNKNOWN_VARIABLE', name)
      raw = serialize(node.nodes.slice(comma + 1))
    }
    const expanded = expandVariables(raw, lookup, { knownMissing, visiting: new Set(visiting).add(name), preserve })
    replace(node, expanded)
    return false
  })
  return parsed.toString()
}

function argumentsOf(nodes) {
  const groups = [[]]
  for (const node of nodes) {
    if (node.type === 'div' && node.value === ',') groups.push([])
    else groups.at(-1).push(node)
  }
  return groups
}

/** 混色百分比只接受数值、百分比、四则运算和 calc/min/max/clamp；保留单位约束，不执行任意文本。 */
function calculatedPercentage(node) {
  const source = valueParser.stringify(node)
  const lexer = /\s*(calc|min|max|clamp|(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?%?|[(),+*/-])/giy
  const tokens = []
  let offset = 0
  const invalid = () => { throw new ColorEvaluationError('INVALID_PERCENTAGE', source) }
  while (offset < source.length) {
    lexer.lastIndex = offset
    const token = lexer.exec(source)
    if (!token) invalid()
    tokens.push(token[1].toLowerCase())
    offset = lexer.lastIndex
  }
  let index = 0
  const primary = () => {
    const token = tokens[index++]
    if (token === '+' || token === '-') {
      const value = primary()
      return { ...value, number: token === '-' ? -value.number : value.number }
    }
    if (token === '(' || token === 'calc') {
      if (token === 'calc' && tokens[index++] !== '(') invalid()
      const value = sum()
      if (tokens[index++] !== ')') invalid()
      return value
    }
    if (token === 'min' || token === 'max' || token === 'clamp') {
      if (tokens[index++] !== '(') invalid()
      const values = [sum()]
      while (tokens[index] === ',') { index++; values.push(sum()) }
      if (tokens[index++] !== ')' || (token === 'clamp' && values.length !== 3)) invalid()
      if (values.some(value => value.percent !== values[0].percent || !Number.isFinite(value.number))) invalid()
      const number = token === 'clamp'
        ? Math.max(values[0].number, Math.min(values[1].number, values[2].number))
        : values.reduce((left, right) => ({ number: token === 'min' ? Math.min(left.number, right.number) : Math.max(left.number, right.number) })).number
      return { number, percent: values[0].percent }
    }
    if (!token || !/^[\d.]/.test(token)) invalid()
    return { number: Number.parseFloat(token), percent: token.endsWith('%') }
  }
  const product = () => {
    let value = primary()
    while (tokens[index] === '*' || tokens[index] === '/') {
      const operator = tokens[index++], right = primary()
      if (operator === '*' ? value.percent && right.percent : right.percent || right.number === 0) invalid()
      value = { number: operator === '*' ? value.number * right.number : value.number / right.number, percent: value.percent || right.percent }
    }
    return value
  }
  const sum = () => {
    let value = product()
    while (tokens[index] === '+' || tokens[index] === '-') {
      const operator = tokens[index++], right = product()
      if (value.percent !== right.percent) invalid()
      value = { number: operator === '+' ? value.number + right.number : value.number - right.number, percent: value.percent }
    }
    return value
  }
  const value = sum()
  if (index !== tokens.length || !value.percent || !Number.isFinite(value.number)) invalid()
  return value.number
}

function stop(nodes) {
  const parts = significant(nodes)
  const percentage = node => node?.type === 'word' && /^(?:\d*\.)?\d+%$/.test(node.value) || node?.type === 'function' && ['calc', 'min', 'max', 'clamp'].includes(node.value.toLowerCase())
  const percentValue = node => node.type === 'function' ? calculatedPercentage(node) : Number.parseFloat(node.value)
  let percent
  if (percentage(parts[0])) percent = percentValue(parts.shift())
  else if (percentage(parts.at(-1))) percent = percentValue(parts.pop())
  if (percent !== undefined && (percent < 0 || percent > 100)) throw new ColorEvaluationError('INVALID_PERCENTAGE', percent)
  try { return { color: colorValue(parts.map(part => valueParser.stringify(part)).join(' ')), percent } }
  catch (error) { error.stop ??= serialize(nodes); throw error }
}

function colorValue(value) {
  const parsed = valueParser(value)
  const parts = significant(parsed.nodes)
  if (parts.length === 1 && parts[0].type === 'function' && parts[0].value.toLowerCase() === 'color-mix') {
    const [space, first, second, extra] = argumentsOf(parts[0].nodes)
    const modeName = /^in\s+(srgb|srgb-linear|oklab|oklch|lab)$/i.exec(serialize(space))?.[1].toLowerCase()
    if (!modeName || !first || !second || extra) throw new ColorEvaluationError('UNSUPPORTED_MIX', value)
    const left = stop(first), right = stop(second)
    const a = left.percent ?? (right.percent === undefined ? 50 : 100 - right.percent)
    const b = right.percent ?? (left.percent === undefined ? 50 : 100 - left.percent)
    const total = a + b
    if (total <= 0) throw new ColorEvaluationError('INVALID_PERCENTAGE', value)
    const mode = { srgb: 'rgb', 'srgb-linear': 'lrgb' }[modeName] ?? modeName
    // Culori 在起点返回未预乘的原色，但仍执行反预乘；端点直接取原色，避免半透明颜色被提亮。
    const mixed = a === 0 ? right.color : b === 0 ? left.color : interpolateWithPremultipliedAlpha([left.color, right.color], mode)(b / total)
    return { ...mixed, alpha: (mixed.alpha ?? 1) * Math.min(1, total / 100) }
  }
  const result = parse(value)
  if (!result) throw new ColorEvaluationError('INVALID_COLOR', value)
  return result
}

const gamut = toGamut('rgb')
const toRgb = converter('rgb')
const number = value => String(Math.round(value * 1e6) / 1e6)
export function rgbValue(color) {
  const raw = toRgb(color)
  // 色域边界的转换浮点误差不应触发感知色域压缩。
  const rgb = raw && [raw.r, raw.g, raw.b].every(value => value >= -1e-5 && value <= 1 + 1e-5) ? raw : gamut(color)
  if (!rgb || ![rgb.r, rgb.g, rgb.b, rgb.alpha ?? 1].every(Number.isFinite)) throw new ColorEvaluationError('INVALID_COLOR', JSON.stringify(color))
  return `rgba(${[rgb.r, rgb.g, rgb.b].map(value => number(Math.max(0, Math.min(1, value)) * 255)).join(',')},${number(rgb.alpha ?? 1)})`
}

export function evaluateColor(value, lookup = () => undefined, options) {
  const expanded = expandVariables(value, lookup, options)
  if (/\bcurrentcolor\b/i.test(expanded)) throw new ColorEvaluationError('CURRENT_COLOR', value)
  return rgbValue(colorValue(expanded))
}
