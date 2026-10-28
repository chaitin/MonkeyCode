import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { snapshotDiagram } from '../src/shared/markdown/diagram-viewport.ts'
import { UI_TEST_TIMEOUT } from './helpers/timeouts.ts'

// Keep the real Mermaid, markstream sanitizer and React renderer. JSDOM only
// needs substitutes for the browser's text measurements and stylesheet API.
const dom = createMarkdownDom()
const window = document.defaultView!
const globals = ['SVGElement', 'DOMParser', 'XMLSerializer', 'CSSStyleSheet']
const saved = globals.map(key => Object.getOwnPropertyDescriptor(globalThis, key))
for (const key of globals) Object.defineProperty(globalThis, key, { configurable: true, value: (window as any)[key] })
;(window.CSSStyleSheet.prototype as any).replaceSync = function (css: string) {
  const style = document.createElement('style')
  style.textContent = css
  document.head.append(style)
  for (const rule of [...style.sheet!.cssRules]) this.insertRule(rule.cssText, this.cssRules.length)
  style.remove()
}
;(window.SVGElement.prototype as any).getComputedTextLength = function () { return (this.textContent ?? '').length * 8 }
;(window.SVGElement.prototype as any).getBBox = function () {
  return { x: 0, y: 0, width: Number(this.getAttribute('width')) || (this.textContent ?? '').length * 8 || 100, height: Number(this.getAttribute('height')) || 40 }
}
window.HTMLElement.prototype.getBoundingClientRect = function () {
  const natural = (this.textContent ?? '').length * 8
  const max = Number.parseFloat(this.style.maxWidth) || natural || 200
  return { x: 0, y: 0, left: 0, top: 0, right: Math.min(natural, max), bottom: 40, width: Math.min(natural, max), height: 40, toJSON() { return this } }
}
const { createRoot } = await import('react-dom/client')
const { MermaidBlockNode } = await import('markstream-react')
const require = createRequire(import.meta.url)
const { default: mermaid } = await import(pathToFileURL(require.resolve('mermaid')).href)
after(() => {
  dom.close()
  globals.forEach((key, index) => saved[index] ? Object.defineProperty(globalThis, key, saved[index]!) : Reflect.deleteProperty(globalThis, key))
})

const code = `flowchart TB
  LOGIN["/login 未登录默认入口<br/>选服务器 · 用户协议 · 语言 → 宿主发起 OAuth"]
  SHELL["工作台 AppShell（三栏，右栏可折叠）"]
  LOGIN -->|"登录态归宿主，前端只做路由守卫"| SHELL
  SHELL --> SIDEBAR["左栏 Sidebar<br/>项目与会话 · 新建 · 设置"]
  SHELL --> WS["右栏 WorkspacePanel<br/>变更 / 文件 / 终端 / 浏览器"]
  SHELL --> SESS["/sessions/:id<br/>消息流 · 计划 · 工具卡 · 审批卡 · Composer"]`

const lines = (root: ParentNode, id: string) => [...root.querySelectorAll<SVGElement>(`g.node[id*="-${id}-"] .text-outer-tspan`)].map(row => ({ text: row.textContent!.trim(), x: row.getAttribute('x'), y: row.getAttribute('y'), dy: row.getAttribute('dy') }))

for (const dark of [false, true]) test(`Mermaid preserves explicit and automatic label wrapping through the preview and dialog snapshot (${dark ? 'dark' : 'light'})`, { timeout: UI_TEST_TIMEOUT }, async t => {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.clear() })
  await React.act(async () => root.render(React.createElement(MermaidBlockNode, { node: { type: 'code_block', language: 'mermaid', code, raw: code, loading: false }, loading: false, isDark: dark, renderDebounceMs: 0, contentStableDelayMs: 0 })))
  for (let attempt = 0; attempt < 80 && !container.querySelector('g.node'); attempt++) {
    await dom.reveal()
    await dom.runIdle()
    await dom.settle()
    await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
  }
  const svg = container.querySelector<SVGSVGElement>('.mermaid-render svg') ?? container.querySelector<SVGSVGElement>('svg:has(g.node)')
  assert.ok(svg, container.textContent ?? 'The real renderer must produce the diagram')
  assert.equal(mermaid.mermaidAPI.getConfig().securityLevel, 'strict')
  assert.equal(svg.querySelectorAll('foreignObject').length, 0, 'labels must be laid out as SVG, avoiding lossy HTML-to-text conversion')
  for (const [id, first] of [['LOGIN', '/login 未登录默认入口'], ['SIDEBAR', '左栏 Sidebar'], ['WS', '右栏 WorkspacePanel'], ['SESS', '/sessions/:id']]) {
    const rows = lines(svg, id)
    assert.ok(rows.length >= 2, id + ' must keep its explicit line break')
    assert.equal(rows[0].text, first)
    assert.equal(new Set(rows.map(row => row.y)).size, rows.length, id + ' lines need distinct vertical positions')
  }
  assert.ok(lines(svg, 'LOGIN').length >= 3, 'the long second line also wraps to the label width')
  assert.ok(lines(svg, 'SESS').length >= 3, 'mixed Chinese and English labels wrap after explicit breaks')
  for (const row of svg.querySelectorAll<SVGTextContentElement>('.text-outer-tspan')) assert.ok(row.getComputedTextLength() <= 200, 'automatic wrapping respects the measured label width')
  const modal = document.createElement('div')
  modal.innerHTML = snapshotDiagram(svg, 'modal').svg
  for (const id of ['LOGIN', 'SIDEBAR', 'WS', 'SESS']) assert.deepEqual(lines(modal, id), lines(svg, id), 'opening the diagram must preserve line positions')
})
