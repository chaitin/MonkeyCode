import assert from 'node:assert/strict'
import test from 'node:test'
import { NATIVE_CHART_TYPES, normalizeChartSpec, renderChartPreview } from './native_chart.mjs'

const categorical = type => ({
  type,
  title: `${type} chart`,
  alt: `${type} chart preview`,
  categories: ['Q1', 'Q2', 'Q3'],
  series: type === 'combo'
    ? [{ name: '收入', type: 'column', values: [12, 18, 24] }, { name: '增速', type: 'line', values: [8, 12, 10] }]
    : [{ name: '收入', values: [12, 18, 24] }],
})
const points = type => ({
  type,
  title: `${type} chart`,
  alt: `${type} chart preview`,
  series: [{ name: '样本', points: [{ x: 1, y: 4, ...(type === 'bubble' ? { size: 10 } : {}) }, { x: 2, y: 7, ...(type === 'bubble' ? { size: 20 } : {}) }] }],
})

test('覆盖跨行业常用原生图表类型并生成静态 SVG 预览', () => {
  assert.deepEqual(NATIVE_CHART_TYPES, ['column', 'bar', 'line', 'area', 'pie', 'doughnut', 'scatter', 'bubble', 'radar', 'combo'])
  for (const type of NATIVE_CHART_TYPES) {
    const spec = ['scatter', 'bubble'].includes(type) ? points(type) : categorical(type)
    const normalized = normalizeChartSpec(spec)
    assert.equal(normalized.type, type)
    const svg = renderChartPreview(spec)
    assert.match(svg, /^<svg/)
    assert.match(svg, new RegExp(`${type} chart preview`))
    assert.doesNotMatch(svg, /<script|javascript:/i)
  }
})

test('拒绝数据长度、饼图系列数和气泡大小错误', () => {
  assert.throws(() => normalizeChartSpec({ ...categorical('line'), series: [{ name: 'x', values: [1] }] }), /length_mismatch/)
  assert.throws(() => normalizeChartSpec({ ...categorical('pie'), series: [{ name: 'a', values: [1, 2, 3] }, { name: 'b', values: [1, 2, 3] }] }), /one_series/)
  assert.throws(() => normalizeChartSpec({ ...points('bubble'), series: [{ name: 'x', points: [{ x: 1, y: 2, size: 0 }] }] }), /bubble_size_invalid/)
})
