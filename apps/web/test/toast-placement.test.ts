/**
 * [INPUT]: 依赖 React、Base UI Dialog、共享通知组件与 Sonner 的实际 DOM。
 * [OUTPUT]: 验证设置和嵌套弹窗开关时，已有通知保留位置和节点。
 * [POS]: 全局通知位置的回归测试，覆盖顶部居中与调用方指定的底部位置。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import * as React from 'react'
import { createSourceLoader } from './helpers/load-source.ts'

const require = createRequire(import.meta.url)
const { JSDOM } = require('jsdom')
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/', pretendToBeVisual: true })
dom.window.PointerEvent ??= dom.window.MouseEvent
dom.window.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })
const previous = new Map<string, PropertyDescriptor | undefined>()
for (const name of ['window', 'document', 'navigator', 'Node', 'Element', 'HTMLElement', 'HTMLInputElement', 'PointerEvent', 'NodeFilter', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'IS_REACT_ACT_ENVIRONMENT']) {
  previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
  const value = name === 'IS_REACT_ACT_ENVIRONMENT' ? true : dom.window[name]
  Object.defineProperty(globalThis, name, { configurable: true, value: typeof value === 'function' && /^[a-z]/.test(name) ? value.bind(dom.window) : value })
}
after(() => {
  dom.window.close()
  for (const [name, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor)
    else Reflect.deleteProperty(globalThis, name)
  }
})
const { createRoot } = await import('react-dom/client')
const sonner = require('sonner')
const loader = createSourceLoader({
  '@hugeicons/core-free-icons': await import('@hugeicons/core-free-icons'),
  '@hugeicons/react': await import('@hugeicons/react'),
  sonner,
})
const components = new URL('../../../packages/ui/src/components/', import.meta.url)
const { Dialog, DialogContent, DialogTitle } = loader.load(fileURLToPath(new URL('dialog.tsx', components)))
const { Toaster } = loader.load(fileURLToPath(new URL('sonner.tsx', components)))

test('open and nested dialogs preserve the configured position of a visible toast', async t => {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove() })
  const render = async (outer: boolean, inner: boolean, position = 'top-center') => {
    await React.act(async () => root.render(React.createElement(React.StrictMode, null,
      React.createElement(Dialog, { open: outer },
        React.createElement(DialogContent, { 'aria-describedby': undefined },
          React.createElement(DialogTitle, null, '设置'),
          React.createElement(Dialog, { open: inner },
            React.createElement(DialogContent, { 'aria-describedby': undefined }, React.createElement(DialogTitle, null, '连接器'))))),
      React.createElement(Toaster, { position }))))
  }
  await render(false, false)
  await React.act(async () => {
    sonner.toast.error('暂时无法连接账号服务，请检查网络。', { duration: Infinity })
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  for (const position of ['top-center', 'bottom-left']) {
    await render(false, false, position)
    const toast = container.querySelector('[data-sonner-toast]')
    assert.ok(toast)
    const [vertical, horizontal] = position.split('-')
    for (const [outer, inner] of [[true, false], [true, true], [true, false], [false, false]] as const) {
      await render(outer, inner, position)
      assert.equal(document.querySelectorAll('[role="dialog"]').length, Number(outer) + Number(inner))
      const stack = container.querySelector('[data-sonner-toaster]')
      assert.equal(stack?.getAttribute('data-y-position'), vertical)
      assert.equal(stack?.getAttribute('data-x-position'), horizontal)
      assert.equal(stack?.querySelector('[data-sonner-toast]'), toast)
    }
  }
})
