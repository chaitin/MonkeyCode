/**
 * [INPUT]: 依赖 qrcode-generator 的纯函数层。
 * [OUTPUT]: 验证二维码 SVG 的形状与可缩放属性。
 * [POS]: 二维码渲染回归；不依赖浏览器或 canvas。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pairingQrSvg, toSchemePayload } from '../src/features/pairing/pairing-qr.ts'

test('生成带 viewBox 的 svg 且包含模块路径', () => {
  const svg = pairingQrSvg('monkeyai-mobile://pair/scan?v=1&server=https%3A%2F%2Fa.com&id=x&secret=y')
  assert.match(svg, /^<svg /)
  assert.ok(svg.includes('viewBox="0 0 208 208"'))
  assert.ok(svg.includes('<path d="M'))
})

test('内容不同则路径不同', () => {
  const first = pairingQrSvg('monkeyai-mobile://pair/scan?secret=a')
  const second = pairingQrSvg('monkeyai-mobile://pair/scan?secret=b')
  assert.notEqual(first, second)
})

test('登录码统一成自定义 scheme，query 原样保留', () => {
  const query = 'v=1&server=https%3A%2F%2Fwork.test&id=x&secret=y'
  assert.equal(toSchemePayload(`monkeyai-mobile://pair/scan?${query}`), `monkeyai-mobile://pair/scan?${query}`)
  assert.equal(toSchemePayload(`https://work.baizhi.cloud/app-link/scan/?${query}`), `monkeyai-mobile://pair/scan?${query}`)
  assert.equal(toSchemePayload(`https://work.baizhi.cloud/app-link/scan?${query}`), `monkeyai-mobile://pair/scan?${query}`)
})

test('不认识的前缀原样返回，不改写内容', () => {
  assert.equal(toSchemePayload('https://other.test/x?y=1'), 'https://other.test/x?y=1')
})
