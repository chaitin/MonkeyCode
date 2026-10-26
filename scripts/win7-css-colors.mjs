/**
 * [INPUT]: 依赖 CSS 值语法树、Culori 颜色转换与调用方提供的变量查找。
 * [OUTPUT]: 展开静态变量或保留显式运行时占位，按 CSS 百分比及预乘 alpha 计算混色，输出 sRGB。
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

function stop(nodes) {
  const parts = significant(nodes)
  const percentage = node => node?.type === 'word' && /^(?:\d*\.)?\d+%$/.test(node.value)
  let percent
  if (percentage(parts[0])) percent = Number.parseFloat(parts.shift().value)
  else if (percentage(parts.at(-1))) percent = Number.parseFloat(parts.pop().value)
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
    const mixed = interpolateWithPremultipliedAlpha([left.color, right.color], mode)(b / total)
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
