#!/usr/bin/env node
// Pick a prepared slide layout. Style templates do not choose composition.
import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const skillRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const localIndex = join(skillRoot, 'layouts/index.json')
const preparedIndex = join(skillRoot, 'layouts/prepared/index.json')

export const PREPARED_STYLES = ['black-gold', 'business', 'cartoon', 'chinese', 'educational', 'flat', 'geometric', 'hand-drawn', 'literary', 'minimalist', 'tech']

const STYLE_ALIASES = [
  ['black-gold', ['黑金', 'black-gold', 'blackgold']],
  ['hand-drawn', ['手绘', 'hand-drawn', 'handdrawn']],
  ['educational', ['教育', '教学', '课件', '科研', 'educational']],
  ['minimalist', ['极简', '简约', 'minimalist', 'minimal']],
  ['geometric', ['几何', 'geometric']],
  ['literary', ['文艺', '杂志', 'literary']],
  ['business', ['商务', '麦肯锡', '清爽专业', 'business']],
  ['chinese', ['中国', '中式', '国风', 'chinese']],
  ['cartoon', ['卡通', '插画', 'cartoon']],
  ['tech', ['科技', 'tech']],
  ['flat', ['扁平', 'flat']],
]

export function resolveStyle(input) {
  const text = String(input ?? '').trim().toLowerCase()
  if (!text) return ''
  if (PREPARED_STYLES.includes(text)) return text
  const hit = STYLE_ALIASES.find(([, aliases]) => aliases.some(alias => text.includes(alias.toLowerCase())))
  return hit?.[0] ?? ''
}

const PREPARED_ROLES = new Set(['cover', 'toc', 'transition', 'content', 'ending'])

export function effectiveRole(layout) {
  const sourceRole = String(layout.id ?? '').match(/^prepared\/([^/]+)\//)?.[1]
  return sourceRole && PREPARED_ROLES.has(sourceRole) ? sourceRole : sourceRole ? '' : layout.role
}

export function eligible(layouts, { role, used = [], exclude = [], style = '' }) {
  const counts = new Map()
  for (const id of used) counts.set(id, (counts.get(id) ?? 0) + 1)
  const last = used.at(-1)
  const blocked = new Set(exclude)
  const resolved = resolveStyle(style)
  const sameRole = layouts.filter(layout => effectiveRole(layout) === role && (!resolved || layout.style === resolved))
  const prepared = sameRole.filter(layout => layout.id.startsWith('prepared/'))
  const pool = prepared.length ? prepared : sameRole
  const fresh = pool.filter(layout => layout.id !== last && (counts.get(layout.id) ?? 0) < 2 && !blocked.has(layout.id))
  if (fresh.length) return fresh
  return pool.filter(layout => layout.id !== last && !blocked.has(layout.id))
}

const INTENT_TERMS = {
  statement: ['statement', 'hero', 'quote', '观点', '结论', '引语'],
  data: ['data', 'metric', 'kpi', 'dashboard', 'progress', '数据', '指标', '增长', 'roi'],
  process: ['process', 'step', 'flow', 'roadmap', '流程', '步骤', '路径'],
  timeline: ['timeline', 'milestone', 'year', '时间线', '里程碑'],
  comparison: ['comparison', 'compare', 'swot', 'versus', 'matrix', '对比', '比较', '矩阵'],
  table: ['table', '表格'],
  case: ['case', 'challenge', 'solution', 'result', '案例', '挑战', '方案', '结果'],
  list: ['list', 'checklist', '要点', '清单'],
  image: ['image', 'photo', 'picture', 'visual', '<img'],
}

export function analyzeMarkup(markup) {
  const text = String(markup ?? '').toLowerCase()
  const classText = [...text.matchAll(/class=["']([^"']+)["']/g)].map(match => match[1]).join(' ')
  const gridColumns = [...classText.matchAll(/grid-cols-(\d+)/g)].map(match => Number(match[1]))
  const itemCount = Math.max(1, ...gridColumns, (text.match(/<li\b/g) ?? []).length, (text.match(/<h3\b/g) ?? []).length)
  const textBlocks = (text.match(/<(?:p|h[1-6]|li|td|th)\b/g) ?? []).length
  const intents = Object.fromEntries(Object.entries(INTENT_TERMS).map(([intent, terms]) => [intent, terms.some(term => text.includes(term))]))
  if (/<table\b/.test(text)) intents.table = true
  if (/<img\b/.test(text)) intents.image = true
  const imageIndex = text.indexOf('<img')
  const firstTextIndex = text.search(/<(?:h[1-6]|p|li|table)\b/)
  return {
    intents,
    itemCount,
    density: textBlocks >= 18 ? 'heavy' : textBlocks >= 9 ? 'medium' : 'light',
    imagePosition: imageIndex < 0 ? 'none' : firstTextIndex < 0 ? 'any' : imageIndex < firstTextIndex ? 'left' : 'right',
  }
}

const densityDistance = (actual, wanted) => Math.abs(['light', 'medium', 'heavy'].indexOf(actual) - ['light', 'medium', 'heavy'].indexOf(wanted))

export function rankLayouts(candidates, { intent = '', density = '', items = 0, image = '' } = {}) {
  const wantedIntents = String(intent).toLowerCase().split(/[,\s/|]+/).filter(Boolean)
  return candidates.map(candidate => {
    const features = candidate.features ?? analyzeMarkup(candidate.markup ?? candidate.description ?? '')
    let score = 0
    for (const wanted of wantedIntents) {
      if (features.intents[wanted]) score += 8
      else if (INTENT_TERMS[wanted]?.some(term => String(candidate.description ?? '').toLowerCase().includes(term))) score += 6
    }
    if (density && ['light', 'medium', 'heavy'].includes(density)) score += 4 - densityDistance(features.density, density) * 2
    if (items > 0) score += Math.max(0, 5 - Math.abs(features.itemCount - items))
    if (image === 'none') score += features.intents.image ? -8 : 5
    else if (image) {
      score += features.intents.image ? 5 : -5
      if (['left', 'right'].includes(image)) score += features.imagePosition === image ? 4 : -2
    }
    return { ...candidate, features, score }
  }).sort((a, b) => b.score - a.score || String(a.id).localeCompare(String(b.id)))
}

function arg(name) {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : ''
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])
if (isMain) {
const role = arg('--role')
const styleInput = arg('--style')
const style = resolveStyle(styleInput)
const used = arg('--used').split(',').map(item => item.trim()).filter(Boolean)
const exclude = arg('--exclude').split(',').map(item => item.trim()).filter(Boolean)
const intent = arg('--intent')
const density = arg('--density')
const items = Number(arg('--items') || 0)
const image = arg('--image')
if (styleInput && !style) {
  console.error(`unknown_style:${styleInput}. use one of ${PREPARED_STYLES.join(',')}`)
  process.exit(1)
}
if (!role) {
  console.error('usage: node pick_layout.mjs --role cover|toc|transition|content|ending --style <style> [--intent data|process|timeline|comparison|table|case|statement|list] [--density light|medium|heavy] [--items N] [--image none|left|right|any] [--used id,id] [--exclude id,id]')
  process.exit(1)
}

const indexes = [
  { file: localIndex, base: join(skillRoot, 'layouts') },
  { file: preparedIndex, base: join(skillRoot, 'layouts/prepared') },
].map(async item => { try { return (JSON.parse(await readFile(item.file, 'utf8'))).map(layout => ({ ...layout, file: join(item.base, layout.file) })) } catch { return [] } })
const layouts = (await Promise.all(indexes)).flat()
const priorTransition = role === 'transition' ? used.find(id => id.startsWith('prepared/transition/') && layouts.some(layout => layout.id === id && (!style || layout.style === style))) : ''
const pool = priorTransition ? layouts.filter(layout => layout.id === priorTransition) : eligible(layouts, { role, used, exclude, style })
if (!pool.length) {
  console.error(`no_layout_for_role:${role}`)
  process.exit(1)
}
const inspected = await Promise.all(pool.map(async layout => {
  try {
    const markup = await readFile(layout.file, 'utf8')
    return { ...layout, features: analyzeMarkup(markup) }
  } catch {
    return layout
  }
}))
const layout = rankLayouts(inspected, { intent, density, items, image })[0]
const { features, score, ...result } = layout
console.log(JSON.stringify(result))
}
