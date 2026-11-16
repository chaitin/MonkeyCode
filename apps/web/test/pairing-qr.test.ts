/**
 * [INPUT]: 依赖 qrcode-generator 的纯函数层。
 * [OUTPUT]: 验证二维码 SVG 的形状与可缩放属性，以及前缀归一的两种 scheme 与边界。
 * [POS]: 二维码渲染回归；不依赖浏览器或 canvas。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pairingQrSvg, toAppLinkPayload } from '../src/pages/settings/sections/pairing-qr.ts'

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

const QUERY = 'v=1&server=https%3A%2F%2Flocalhost%3A8787&id=11111111-2222-4333-8444-555555555555&secret=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'

test('自定义 scheme 归一成 https，query 一个字符都不变', () => {
  const out = toAppLinkPayload(`monkeyai-mobile://pair/scan?${QUERY}`)
  assert.equal(out, `https://work.baizhi.cloud/app-link/scan/?${QUERY}`)
})

test('已经是 https 就原样返回，不二次改写', () => {
  const url = `https://work.baizhi.cloud/app-link/scan/?${QUERY}`
  assert.equal(toAppLinkPayload(url), url)
  const legacy = `https://work.baizhi.cloud/app-link/scan?${QUERY}`
  assert.equal(toAppLinkPayload(legacy), legacy)
})

test('不认识的前缀原样返回，不探测不报错', () => {
  assert.equal(toAppLinkPayload('https://example.com/x?v=1'), 'https://example.com/x?v=1')
  assert.equal(toAppLinkPayload('monkeyai-mobile://oauth/callback?code=1'), 'monkeyai-mobile://oauth/callback?code=1')
})

test('两种下发形式经归一后渲染出同一张二维码', () => {
  const a = pairingQrSvg(toAppLinkPayload(`monkeyai-mobile://pair/scan?${QUERY}`))
  const b = pairingQrSvg(`https://work.baizhi.cloud/app-link/scan/?${QUERY}`)
  assert.equal(a, b)
})

test('参数里的特殊字符不被重编码', () => {
  // 服务端校验的是原字符串，%E4%B8%AD%E6%96%87 这种百分号编码必须原样带过去
  const raw = 'monkeyai-mobile://pair/scan?v=1&server=https%3A%2F%2Fa.com%2F%E4%B8%AD%E6%96%87&id=x&secret=y'
  const out = toAppLinkPayload(raw)
  assert.ok(out.includes('server=https%3A%2F%2Fa.com%2F%E4%B8%AD%E6%96%87'))
})
