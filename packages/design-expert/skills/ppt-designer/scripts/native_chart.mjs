#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const NATIVE_CHART_TYPES = ['column', 'bar', 'line', 'area', 'pie', 'doughnut', 'scatter', 'bubble', 'radar', 'combo']
const CATEGORICAL = new Set(['column', 'bar', 'line', 'area', 'pie', 'doughnut', 'radar', 'combo'])
const COMBO_TYPES = new Set(['column', 'bar', 'line', 'area'])
const GROUPINGS = new Set(['standard', 'clustered', 'stacked', 'percentStacked'])
const LEGEND_POSITIONS = new Set(['b', 't', 'l', 'r'])
const finite = value => typeof value === 'number' && Number.isFinite(value)
const cleanText = (value, field, required = true) => {
  const text = typeof value === 'string' ? value.trim() : ''
  if (required && !text) throw new Error(`chart_${field}_required`)
  if (text.length > 240) throw new Error(`chart_${field}_too_long`)
  return text
}
const cleanColor = value => {
  const color = String(value ?? '').replace(/^#/, '').toUpperCase()
  if (!/^[0-9A-F]{6}$/.test(color)) throw new Error('chart_color_must_be_hex')
  return color
}
const numericArray = (values, field, expected) => {
  if (!Array.isArray(values) || !values.length || values.some(value => !finite(value))) throw new Error(`chart_${field}_must_be_numbers`)
  if (expected !== undefined && values.length !== expected) throw new Error(`chart_${field}_length_mismatch`)
  return [...values]
}

export function normalizeChartSpec(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('chart_spec_must_be_object')
  const type = String(input.type ?? '').trim()
  if (!NATIVE_CHART_TYPES.includes(type)) throw new Error(`chart_type_unsupported:${type}`)
  const title = cleanText(input.title, 'title', false)
  const alt = cleanText(input.alt || title, 'alt')
  const source = cleanText(input.source, 'source', false)
  const colors = (input.colors ?? ['2563EB', '0F766E', 'D97706', '7C3AED', 'DC2626', '64748B']).map(cleanColor)
  if (!colors.length || colors.length > 12) throw new Error('chart_colors_count_invalid')
  const optionsInput = input.options && typeof input.options === 'object' ? input.options : {}
  const grouping = optionsInput.grouping ?? (['column', 'bar'].includes(type) ? 'clustered' : 'standard')
  if (!GROUPINGS.has(grouping)) throw new Error('chart_grouping_invalid')
  const legendPosition = optionsInput.legendPosition ?? 'b'
  if (!LEGEND_POSITIONS.has(legendPosition)) throw new Error('chart_legend_position_invalid')
  const options = {
    grouping,
    showLegend: optionsInput.showLegend !== false,
    legendPosition,
    showDataLabels: optionsInput.showDataLabels === true,
    showPercent: optionsInput.showPercent === true,
    showCategoryName: optionsInput.showCategoryName === true,
    showSeriesName: optionsInput.showSeriesName === true,
    categoryAxisTitle: cleanText(optionsInput.categoryAxisTitle, 'category_axis_title', false),
    valueAxisTitle: cleanText(optionsInput.valueAxisTitle, 'value_axis_title', false),
    valueFormat: cleanText(optionsInput.valueFormat, 'value_format', false),
    minValue: optionsInput.minValue === undefined ? undefined : Number(optionsInput.minValue),
    maxValue: optionsInput.maxValue === undefined ? undefined : Number(optionsInput.maxValue),
  }
  if (options.minValue !== undefined && !finite(options.minValue)) throw new Error('chart_min_value_invalid')
  if (options.maxValue !== undefined && !finite(options.maxValue)) throw new Error('chart_max_value_invalid')
  if (options.minValue !== undefined && options.maxValue !== undefined && options.minValue >= options.maxValue) throw new Error('chart_axis_range_invalid')

  if (CATEGORICAL.has(type)) {
    if (!Array.isArray(input.categories) || input.categories.length < 1 || input.categories.length > 50) throw new Error('chart_categories_count_invalid')
    const categories = input.categories.map(value => cleanText(String(value), 'category'))
    if (!Array.isArray(input.series) || input.series.length < 1 || input.series.length > 12) throw new Error('chart_series_count_invalid')
    const series = input.series.map((entry, index) => {
      if (!entry || typeof entry !== 'object') throw new Error('chart_series_invalid')
      const seriesType = type === 'combo' ? String(entry.type ?? '') : type
      if (type === 'combo' && !COMBO_TYPES.has(seriesType)) throw new Error(`chart_combo_series_type_invalid:${seriesType}`)
      return {
        name: cleanText(entry.name || `系列 ${index + 1}`, 'series_name'),
        type: seriesType,
        values: numericArray(entry.values, 'series_values', categories.length),
        color: entry.color ? cleanColor(entry.color) : colors[index % colors.length],
      }
    })
    if (['pie', 'doughnut'].includes(type) && series.length !== 1) throw new Error('chart_pie_requires_one_series')
    return { version: 1, type, title, alt, source, categories, series, colors, options }
  }

  if (!Array.isArray(input.series) || input.series.length < 1 || input.series.length > 12) throw new Error('chart_series_count_invalid')
  const series = input.series.map((entry, index) => {
    if (!entry || typeof entry !== 'object' || !Array.isArray(entry.points) || !entry.points.length || entry.points.length > 100) throw new Error('chart_points_count_invalid')
    const points = entry.points.map(point => {
      if (!point || !finite(point.x) || !finite(point.y)) throw new Error('chart_point_xy_invalid')
      if (type === 'bubble' && (!finite(point.size) || point.size <= 0)) throw new Error('chart_bubble_size_invalid')
      return { x: point.x, y: point.y, ...(type === 'bubble' ? { size: point.size } : {}) }
    })
    return {
      name: cleanText(entry.name || `系列 ${index + 1}`, 'series_name'),
      points,
      color: entry.color ? cleanColor(entry.color) : colors[index % colors.length],
    }
  })
  const xAxis = series[0].points.map(point => point.x)
  if (series.some(entry => entry.points.length !== xAxis.length || entry.points.some((point, index) => point.x !== xAxis[index]))) throw new Error('chart_scatter_series_x_values_must_match')
  return { version: 1, type, title, alt, source, series, colors, options }
}

const esc = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char])
const niceMax = value => {
  if (!(value > 0)) return 1
  const power = 10 ** Math.floor(Math.log10(value))
  return Math.ceil(value / power * 2) / 2 * power
}
const polar = (cx, cy, radius, angle) => [cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius]

export function renderChartPreview(input, { width = 1200, height = 620 } = {}) {
  const spec = normalizeChartSpec(input)
  const color = index => `#${spec.series[index]?.color ?? spec.colors[index % spec.colors.length]}`
  const ink = '#334155', muted = '#64748B', grid = '#E2E8F0', background = '#FFFFFF'
  const margin = { l: 90, r: 42, t: spec.title ? 72 : 36, b: spec.source ? 82 : 62 }
  const plot = { x: margin.l, y: margin.t, w: width - margin.l - margin.r, h: height - margin.t - margin.b }
  const parts = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(spec.alt)}">`, `<rect width="${width}" height="${height}" fill="${background}"/>`]
  if (spec.title) parts.push(`<text x="${plot.x}" y="34" fill="${ink}" font-family="Arial,sans-serif" font-size="24" font-weight="700">${esc(spec.title)}</text>`)

  if (['pie', 'doughnut'].includes(spec.type)) {
    const values = spec.series[0].values.map(value => Math.max(0, value)), total = values.reduce((sum, value) => sum + value, 0) || 1
    const cx = plot.x + plot.w * .38, cy = plot.y + plot.h / 2, radius = Math.min(plot.h * .42, plot.w * .26)
    let angle = -Math.PI / 2
    values.forEach((value, index) => {
      const next = angle + value / total * Math.PI * 2
      const [x1, y1] = polar(cx, cy, radius, angle), [x2, y2] = polar(cx, cy, radius, next)
      const large = next - angle > Math.PI ? 1 : 0
      let path = `M ${cx} ${cy} L ${x1} ${y1} A ${radius} ${radius} 0 ${large} 1 ${x2} ${y2} Z`
      if (spec.type === 'doughnut') {
        const inner = radius * .58, [ix2, iy2] = polar(cx, cy, inner, next), [ix1, iy1] = polar(cx, cy, inner, angle)
        path = `M ${x1} ${y1} A ${radius} ${radius} 0 ${large} 1 ${x2} ${y2} L ${ix2} ${iy2} A ${inner} ${inner} 0 ${large} 0 ${ix1} ${iy1} Z`
      }
      parts.push(`<path d="${path}" fill="${color(index)}" stroke="#fff" stroke-width="2"/>`)
      const mid = (angle + next) / 2, [lx, ly] = polar(cx, cy, radius * .72, mid)
      if (value / total >= .05) parts.push(`<text x="${lx}" y="${ly + 5}" text-anchor="middle" fill="#fff" font-family="Arial,sans-serif" font-size="14" font-weight="700">${Math.round(value / total * 100)}%</text>`)
      angle = next
    })
    spec.categories.forEach((label, index) => parts.push(`<rect x="${plot.x + plot.w * .72}" y="${plot.y + 32 + index * 30}" width="14" height="14" fill="${color(index)}"/><text x="${plot.x + plot.w * .72 + 24}" y="${plot.y + 44 + index * 30}" fill="${ink}" font-family="Arial,sans-serif" font-size="15">${esc(label)}</text>`))
  } else if (spec.type === 'radar') {
    const values = spec.series.flatMap(series => series.values), max = niceMax(Math.max(...values, 1)), cx = plot.x + plot.w / 2, cy = plot.y + plot.h / 2, radius = Math.min(plot.w, plot.h) * .38
    for (let level = 1; level <= 5; level++) {
      const points = spec.categories.map((_, i) => polar(cx, cy, radius * level / 5, -Math.PI / 2 + i * Math.PI * 2 / spec.categories.length).join(',')).join(' ')
      parts.push(`<polygon points="${points}" fill="none" stroke="${grid}"/>`)
    }
    spec.categories.forEach((label, i) => {
      const angle = -Math.PI / 2 + i * Math.PI * 2 / spec.categories.length, [x, y] = polar(cx, cy, radius, angle), [lx, ly] = polar(cx, cy, radius + 24, angle)
      parts.push(`<line x1="${cx}" y1="${cy}" x2="${x}" y2="${y}" stroke="${grid}"/><text x="${lx}" y="${ly + 5}" text-anchor="middle" fill="${muted}" font-family="Arial,sans-serif" font-size="13">${esc(label)}</text>`)
    })
    spec.series.forEach((series, si) => {
      const points = series.values.map((value, i) => polar(cx, cy, radius * value / max, -Math.PI / 2 + i * Math.PI * 2 / spec.categories.length).join(',')).join(' ')
      parts.push(`<polygon points="${points}" fill="${color(si)}22" stroke="${color(si)}" stroke-width="3"/>`)
    })
  } else if (['scatter', 'bubble'].includes(spec.type)) {
    const points = spec.series.flatMap(series => series.points), minX = Math.min(...points.map(point => point.x)), maxX = Math.max(...points.map(point => point.x)), minY = Math.min(...points.map(point => point.y)), maxY = Math.max(...points.map(point => point.y)), maxSize = Math.max(...points.map(point => point.size ?? 1))
    const sx = value => plot.x + (value - minX) / (maxX - minX || 1) * plot.w, sy = value => plot.y + plot.h - (value - minY) / (maxY - minY || 1) * plot.h
    for (let i = 0; i <= 5; i++) parts.push(`<line x1="${plot.x}" y1="${plot.y + plot.h * i / 5}" x2="${plot.x + plot.w}" y2="${plot.y + plot.h * i / 5}" stroke="${grid}"/>`)
    spec.series.forEach((series, si) => series.points.forEach(point => parts.push(`<circle cx="${sx(point.x)}" cy="${sy(point.y)}" r="${spec.type === 'bubble' ? 5 + Math.sqrt(point.size / maxSize) * 22 : 7}" fill="${color(si)}88" stroke="${color(si)}" stroke-width="2"/>`)))
  } else if (spec.type === 'bar') {
    const values = spec.series.flatMap(series => series.values), max = spec.options.maxValue ?? niceMax(Math.max(...values, 1)), min = spec.options.minValue ?? Math.min(0, ...values), sx = value => plot.x + (value - min) / (max - min || 1) * plot.w
    const band = plot.h / spec.categories.length, groupHeight = band * .72, barHeight = groupHeight / spec.series.length
    for (let i = 0; i <= 5; i++) { const value = min + (max - min) * i / 5, x = plot.x + plot.w * i / 5; parts.push(`<line x1="${x}" y1="${plot.y}" x2="${x}" y2="${plot.y + plot.h}" stroke="${grid}"/><text x="${x}" y="${plot.y + plot.h + 24}" text-anchor="middle" fill="${muted}" font-family="Arial,sans-serif" font-size="12">${Math.round(value * 100) / 100}</text>`) }
    spec.categories.forEach((label, index) => {
      parts.push(`<text x="${plot.x - 12}" y="${plot.y + band * (index + .5) + 5}" text-anchor="end" fill="${muted}" font-family="Arial,sans-serif" font-size="12">${esc(label)}</text>`)
      spec.series.forEach((series, si) => { const value = series.values[index], start = sx(Math.min(0, value)), end = sx(Math.max(0, value)); parts.push(`<rect x="${start}" y="${plot.y + index * band + (band - groupHeight) / 2 + si * barHeight}" width="${Math.max(1, end - start)}" height="${Math.max(2, barHeight - 4)}" fill="${color(si)}"/>`) })
    })
  } else {
    const values = spec.series.flatMap(series => series.values), max = spec.options.maxValue ?? niceMax(Math.max(...values, 1)), min = spec.options.minValue ?? Math.min(0, ...values), sy = value => plot.y + plot.h - (value - min) / (max - min || 1) * plot.h
    for (let i = 0; i <= 5; i++) {
      const value = min + (max - min) * (5 - i) / 5, y = plot.y + plot.h * i / 5
      parts.push(`<line x1="${plot.x}" y1="${y}" x2="${plot.x + plot.w}" y2="${y}" stroke="${grid}"/><text x="${plot.x - 12}" y="${y + 5}" text-anchor="end" fill="${muted}" font-family="Arial,sans-serif" font-size="12">${Math.round(value * 100) / 100}</text>`)
    }
    const count = spec.categories.length, band = plot.w / count
    const barSeries = spec.series.filter(series => ['column', 'bar'].includes(series.type))
    spec.series.forEach((series, si) => {
      const seriesType = series.type === 'combo' ? 'column' : series.type
      if (seriesType === 'column') {
        const groupWidth = band * .72, barWidth = groupWidth / Math.max(1, barSeries.length), barIndex = barSeries.indexOf(series)
        series.values.forEach((value, i) => { const x = plot.x + i * band + (band - groupWidth) / 2 + Math.max(0, barIndex) * barWidth, y = sy(Math.max(value, 0)), base = sy(Math.min(value, 0)); parts.push(`<rect x="${x}" y="${Math.min(y, base)}" width="${Math.max(2, barWidth - 4)}" height="${Math.abs(base - y)}" fill="${color(si)}"/>`) })
      } else {
        const points = series.values.map((value, i) => `${plot.x + band * (i + .5)},${sy(value)}`).join(' ')
        if (seriesType === 'area') parts.push(`<polygon points="${plot.x + band * .5},${sy(0)} ${points} ${plot.x + band * (count - .5)},${sy(0)}" fill="${color(si)}22"/>`)
        parts.push(`<polyline points="${points}" fill="none" stroke="${color(si)}" stroke-width="4" stroke-linejoin="round"/>`)
      }
    })
    spec.categories.forEach((label, i) => parts.push(`<text x="${plot.x + band * (i + .5)}" y="${plot.y + plot.h + 26}" text-anchor="middle" fill="${muted}" font-family="Arial,sans-serif" font-size="12">${esc(label)}</text>`))
  }
  if (spec.source) parts.push(`<text x="${plot.x}" y="${height - 18}" fill="${muted}" font-family="Arial,sans-serif" font-size="11">${esc(spec.source)}</text>`)
  parts.push('</svg>')
  return parts.join('')
}

async function main() {
  const [input, output] = process.argv.slice(2)
  if (!input || !output) throw new Error('usage: node native_chart.mjs <chart.json> <preview.svg>')
  const spec = JSON.parse(await readFile(resolve(input), 'utf8'))
  await writeFile(resolve(output), renderChartPreview(spec))
  console.log(JSON.stringify({ output: resolve(output), type: normalizeChartSpec(spec).type }))
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main().catch(error => { console.error(error.message); process.exit(1) })
